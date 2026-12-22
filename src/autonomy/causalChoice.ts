import { canonicalDigest } from '../contentDigest';
import type { CausalSpine } from '../kernel/causalSpine';
import { CausalSpineForkLedger } from '../kernel/causalSpineFork';
import type { PolicyAction, PolicyContext, PolicyDecision } from './policyEngine';
import { classifyClickRisk } from './policyEngineUtil';
import type { CausalFeedback } from './causalRun';
import { isCanonicalNativeWindowId } from '../physicalExecution/contracts';
import { parseHotkeyCriterion, parseScrollCriterion, parseTypeCriterion } from './criteriaEval';

type Option = { action: PolicyAction; key: string; weight: number; value: number };
type Path = { steps: Option[]; score: number };
type Mode = 'rank' | 'alternate' | 'review';
interface Choice {
  mode: Mode;
  continuation?: 'matched' | 'replanned';
  scope: string;
  actionDigest: string;
  prefix: string;
  selected: string;
  ledger: string;
  paths: { steps: string[]; score: number; fork: string }[];
}

// A continuation is conditional on the preceding click having no effect.
// A changed screen ends it. The weights are heuristics, not calibrated odds.
function continuation(first: Option, rest: Option[], depth: number): Path {
  let tail: Path = { steps: [], score: 0 };
  if (depth > 1) {
    for (const option of rest) {
      const next = continuation(option, rest.filter(other => other !== option), depth - 1);
      if (next.score > tail.score) tail = next;
    }
  }
  return { steps: [first, ...tail.steps],
    score: first.weight * first.value - 0.04 + 0.82 * (1 - first.weight) * tail.score };
}

const SAFE_NAVIGATION_KEYS = new Set([
  'esc', 'tab', 'shift', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright',
  'pageup', 'pagedown', 'home', 'end',
]);

const INPUT_SEMANTIC_RE = /(?:输入|键入|填入|填写|填上|填|密码|\benter\b|\bpassword\b)/i;

function boundedUtility(action: PolicyAction): number {
  return typeof action.utility === 'number' && Number.isFinite(action.utility)
    ? Math.max(0.05, Math.min(1, action.utility)) : 0.05;
}

function exactPayloadKeys(payload: Record<string, unknown> | undefined, keys: readonly string[]): boolean {
  if (!payload) return false;
  const actual = Object.keys(payload).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function exactPayloadKeysOneOf(payload: Record<string, unknown> | undefined,
                               variants: readonly (readonly string[])[]): boolean {
  return variants.some(keys => exactPayloadKeys(payload, keys));
}

function groundedElement(ctx: PolicyContext, target: PolicyAction['target']):
  { confidence: number; role?: string; element: PolicyContext['snapshot']['elements'][number] } | null {
  if (!target?.label?.trim() || !target.bbox || !target.center) return null;
  const { snapshot } = ctx;
  const { x0, y0, x1, y1 } = target.bbox;
  const { x, y } = target.center;
  if (!(Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1) &&
        Number.isFinite(x) && Number.isFinite(y) && 0 <= x0 && x0 < x1 && x1 <= snapshot.width &&
        0 <= y0 && y0 < y1 && y1 <= snapshot.height && x >= x0 && x < x1 && y >= y0 && y < y1)) return null;
  const elements = snapshot.elements.filter(el => el.interactive === true &&
    el.bbox.x0 <= x && x < el.bbox.x1 && el.bbox.y0 <= y && y < el.bbox.y1);
  const element = elements[0];
  if (elements.length !== 1 || !element || element.label !== target.label || element.center.x !== x ||
      element.center.y !== y || element.bbox.x0 !== x0 || element.bbox.y0 !== y0 ||
      element.bbox.x1 !== x1 || element.bbox.y1 !== y1 ||
      !(element.confidence > 0 && element.confidence <= 1)) return null;
  return { confidence: element.confidence, role: element.role, element };
}

function finitePoint(value: unknown): value is { x: number; y: number } {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Number.isFinite((value as { x?: unknown }).x) && Number.isFinite((value as { y?: unknown }).y) &&
    Object.keys(value).sort().join(',') === 'x,y';
}

function browserActionCandidate(ctx: PolicyContext, action: PolicyAction,
                                criterion: string, group: string): Option | null {
  const { target, payload } = action;
  if ((action.kind !== 'hover' && action.kind !== 'focus') || action.riskTier !== 'benign' ||
      !target || !payload || payload.criterion !== criterion || payload.grounding !== 'browser-control' ||
      typeof payload.evidence !== 'string' || payload.evidence.trim() === '' ||
      !Number.isSafeInteger(payload.browserStep) || (payload.browserStep as number) < 0 ||
      (payload.browserStep as number) > 100 ||
      !exactPayloadKeysOneOf(payload, [
        ['browserStep', 'criterion', 'evidence', 'grounding'],
        ['browserObservation', 'browserStep', 'criterion', 'evidence', 'grounding'],
        ['browserStep', 'causalGroup', 'criterion', 'evidence', 'grounding'],
        ['browserObservation', 'browserStep', 'causalGroup', 'criterion', 'evidence', 'grounding'],
      ])) return null;
  const candidateGroup = typeof payload.causalGroup === 'string' ? payload.causalGroup : criterion;
  if (candidateGroup !== group) return null;
  const grounded = groundedElement(ctx, target);
  if (!grounded) return null;
  if (action.kind === 'focus' && !['input', 'textarea', 'textbox'].includes(grounded.role?.toLowerCase() ?? '')) {
    return null;
  }
  const value = boundedUtility(action) * grounded.confidence;
  return { action, key: canonicalDigest({ kind: action.kind, payload, target }),
    weight: action.kind === 'focus' ? 0.76 : 0.68, value };
}

// Alternatives must have the same current grounding and criterion as a
// normal policy click. Never infer eligibility from an action label alone.
function candidate(ctx: PolicyContext, action: PolicyAction, criterion: string, group = criterion): Option | null {
  const { target, payload } = action;
  if (action.recoveryBinding || !payload || typeof payload.criterion !== 'string' ||
      !ctx.spec.successCriteria.includes(payload.criterion)) return null;
  const candidateGroup = typeof payload.causalGroup === 'string' ? payload.causalGroup : payload.criterion;
  if (candidateGroup !== group) return null;
  if (action.kind === 'scroll') {
    const parsed = parseScrollCriterion(payload.criterion);
    if (!parsed || !exactPayloadKeys(payload, payload.causalGroup === undefined
      ? ['amount', 'criterion', 'direction'] : ['amount', 'causalGroup', 'criterion', 'direction']) ||
        payload.direction !== parsed.direction || payload.amount !== parsed.amount) return null;
    const value = boundedUtility(action);
    return { action, key: canonicalDigest({ kind: action.kind, payload }), weight: 0.82, value };
  }
  if (action.kind === 'hotkey') {
    const expected = parseHotkeyCriterion(payload.criterion);
    const rawKeys = payload.keys;
    const keys = Array.isArray(rawKeys) && rawKeys.every(key => typeof key === 'string')
      ? rawKeys.map(key => key.toLowerCase()) : [];
    if (!expected || !keys.length || !keys.every(key => SAFE_NAVIGATION_KEYS.has(key)) ||
        keys.length !== expected.length || keys.some((key, index) => key !== expected[index]) ||
        !exactPayloadKeys(payload, payload.causalGroup === undefined
          ? ['criterion', 'keys'] : ['causalGroup', 'criterion', 'keys'])) return null;
    const value = boundedUtility(action);
    return { action, key: canonicalDigest({ kind: action.kind, payload }), weight: 0.86, value };
  }
  if (action.kind === 'hover' || action.kind === 'focus') {
    return browserActionCandidate(ctx, action, criterion, group);
  }
  if (action.kind === 'type') {
    if (action.riskTier !== 'benign' || typeof payload.text !== 'string' || payload.text.length === 0 ||
        payload.text.length > 200 || /[\x00-\x1F\x7F]/.test(payload.text) ||
        (!parseTypeCriterion(payload.criterion) && !INPUT_SEMANTIC_RE.test(payload.criterion)) ||
        (Object.hasOwn(payload, 'clearFirst') && typeof payload.clearFirst !== 'boolean') ||
        !exactPayloadKeysOneOf(payload, payload.causalGroup === undefined
          ? [['criterion', 'text'], ['clearFirst', 'criterion', 'text']]
          : [['causalGroup', 'criterion', 'text'], ['causalGroup', 'clearFirst', 'criterion', 'text']])) return null;
    if (target) {
      const grounded = groundedElement(ctx, target);
      if (!grounded || grounded.role?.toLowerCase() !== 'input') return null;
    }
    const value = boundedUtility(action);
    return { action, key: canonicalDigest({ kind: action.kind, payload, target }), weight: 0.84, value };
  }
  if (action.kind === 'drag') {
    const end = payload.end;
    if (action.riskTier !== 'benign' || !target || typeof payload.toLabel !== 'string' ||
        payload.toLabel.trim() === '' || !finitePoint(end) ||
        !exactPayloadKeys(payload, payload.causalGroup === undefined
          ? ['criterion', 'end', 'toLabel'] : ['causalGroup', 'criterion', 'end', 'toLabel']) ||
        classifyClickRisk(`${target.label} ${payload.toLabel}`) !== 'benign') return null;
    const source = groundedElement(ctx, target);
    if (!source) return null;
    const destination = ctx.snapshot.elements.filter(el => el.interactive === true &&
      el.label === payload.toLabel && el.center.x === end.x && el.center.y === end.y &&
      el.bbox.x0 <= end.x && end.x < el.bbox.x1 &&
      el.bbox.y0 <= end.y && end.y < el.bbox.y1);
    const dest = destination[0];
    if (destination.length !== 1 || !dest || (dest.center.x === source.element.center.x &&
        dest.center.y === source.element.center.y)) return null;
    const value = boundedUtility(action) * Math.min(source.confidence, dest.confidence);
    return { action, key: canonicalDigest({ kind: action.kind, payload, target }), weight: 0.78, value };
  }
  if (action.kind === 'switch_window') {
    if (action.riskTier !== 'sensitive' || typeof payload.windowId !== 'string' ||
        !isCanonicalNativeWindowId(payload.windowId) ||
        !exactPayloadKeys(payload, payload.causalGroup === undefined
          ? ['criterion', 'windowId'] : ['causalGroup', 'criterion', 'windowId'])) return null;
    const value = boundedUtility(action);
    return { action, key: canonicalDigest({ kind: action.kind, payload }), weight: 0.74, value };
  }
  if (action.riskTier !== 'benign' || action.kind !== 'click' || payload.criterion !== criterion || !target?.label?.trim() || !target.bbox || !target.center ||
      classifyClickRisk(target.label) !== 'benign' || Object.keys(payload).some(k => k !== 'criterion' && k !== 'matchScore') ||
      typeof payload.matchScore !== 'number' || !(payload.matchScore > 0 && payload.matchScore <= 1)) return null;
  const grounded = groundedElement(ctx, target);
  if (!grounded) return null;
  return { action, key: canonicalDigest({ target, criterion }), weight: 0.1 + 0.8 * grounded.confidence,
    value: payload.matchScore };
}

export class CausalChoice {
  #pending?: Choice;
  #frame: string | null = null;
  #scope = '';
  #intent = '';
  #continuation?: string;
  #misses = new Set<string>();
  #review: 'needed' | 'done' | null = null;
  #last?: Choice & { observed: CausalFeedback['observed'] };
  #planned = 0;
  #paths = 0;
  #maxDepth = 0;
  #matched = 0;
  #replanned = 0;
  #alternates = 0;
  #recovered = 0;
  #reviews = 0;
  #stops = 0;

  get needsObservation(): boolean { return !!this.#misses.size || this.#review !== null; }

  reset(): void {
    this.#pending = undefined;
    this.#frame = null;
    this.#scope = '';
    this.#intent = '';
    this.#continuation = undefined;
    this.#misses.clear();
    this.#review = null;
  }

  #stop(): PolicyDecision {
    this.#stops++;
    return { action: { kind: 'escalate', payload: { reason: 'causal-review-exhausted' },
      rationale: '未取得新的可执行证据，停止重复点击', expectedEffect: '移交核对', riskTier: 'benign', utility: 0 },
      degraded: false, uncertain: true };
  }

  propose(live: CausalSpine, ctx: PolicyContext, decision: PolicyDecision,
          surface: string | null, revision: string | null, digest: (a: PolicyAction) => string): PolicyDecision {
    this.#pending = undefined;
    const { snapshot, budgetRemaining: budget } = ctx;
    const criterion = decision.action.payload?.criterion;
    if (typeof criterion !== 'string' || !ctx.spec.successCriteria.includes(criterion)) return decision;
    const intent = canonicalDigest({ surface, revision, criterion, goal: ctx.spec.goal });
    if (this.#intent !== intent) this.reset();
    if (!snapshot.dhash || snapshot.popups.length || snapshot.degraded.includes('perception-gate-skipped') ||
        !budget || !(budget.steps >= 1 && budget.ms >= 12))
      return this.needsObservation ? this.#stop() : decision;
    const group = typeof decision.action.payload?.causalGroup === 'string'
      ? decision.action.payload.causalGroup : criterion;
    const primary = candidate(ctx, decision.action, criterion, group);
    if (!primary) return this.needsObservation ? this.#stop() : decision;
    const scope = canonicalDigest({ intent, frame: snapshot.dhash,
      width: snapshot.width, height: snapshot.height });
    // A changed image invalidates hypothetical continuations, but cannot
    // by itself prove that an ambiguous prior dispatch was never delivered.
    if (this.#scope !== scope) {
      this.#misses.clear();
      this.#continuation = undefined;
    }
    this.#intent = intent;
    this.#scope = scope;
    const pool = [primary];
    const seen = new Set([primary.key]);
    for (const item of (decision.candidates ?? []).slice(0, 8)) {
      if (pool.length === 4) break;
      const option = candidate(ctx, item, criterion, group);
      if (!option || seen.has(option.key)) continue;
      pool.push(option);
      seen.add(option.key);
    }
    // A lone grounded target keeps the ordinary policy contract. The bounded
    // selector is for genuine candidate competition or an already-open
    // recovery state.
    if (pool.length < 2 && !this.#misses.size && !this.#review) return decision;
    let mode: Mode = this.#misses.size ? 'alternate' : 'rank';
    let eligible = pool.filter(option => !this.#misses.has(option.key));
    if (this.#review || !eligible.length) {
      const ob = ctx.observationBudget;
      if (this.#review === 'done' || (ob?.enabled && (ob.remainingActions <= 0 || ob.remainingMs <= 0 ||
          ob.consecutiveNoGain >= ob.limits.maxNoGain))) {
        return this.#stop();
      }
      mode = 'review';
      const region = primary.action.target?.bbox ?? { x0: 0, y0: 0, x1: snapshot.width, y1: snapshot.height };
      const review: PolicyAction = { kind: 'inspect', payload: { region: { ...region }, criterion },
        rationale: '上一步未确认生效，重新检查目标区域', expectedEffect: 'none', riskTier: 'benign', utility: 0.2 };
      eligible = [{ action: review, key: digest(review), weight: 1, value: 0.2 }];
    }

    const depth = Math.min(3, Math.floor(budget.steps));
    const paths = eligible.map(item => continuation(item, eligible.filter(x => x !== item), depth))
      .sort((a, b) => b.score - a.score);
    const forks = new CausalSpineForkLedger({ maxBranches: 4 });
    const summaries = paths.map(path => {
      const id = forks.fork(live).forkId;
      if (!id) throw new Error('candidate fork unavailable');
      const steps = path.steps.map(o => o.key);
      for (const [i, key] of steps.entries()) {
        const end = i === steps.length - 1;
        for (const stage of ['decide', 'act', 'verify', 'terminal'] as const) {
          const status = stage === 'decide' || stage === 'act' ? 'accepted' : end && mode !== 'review' ? 'completed' : 'unknown';
          if (!forks.record(id, { stage, status, evidence: { key, index: i }, at: i + 1 }).accepted)
            throw new Error('invalid candidate transition');
        }
      }
      if (!forks.seal(id).ok) throw new Error('candidate seal failed');
      return { steps, score: Number(path.score.toFixed(6)), fork: id };
    });
    const best = paths[0]!.steps[0]!;
    const proposal = forks.adopt(summaries[0]!.fork, live).proposal;
    if (!proposal) throw new Error('candidate prefix changed');
    this.#frame = snapshot.dhash;
    this.#pending = { mode, scope, prefix: proposal.parentSnapshotDigest, selected: best.key,
      ...(this.#continuation ? { continuation: best.key === this.#continuation ? 'matched' : 'replanned' } : {}),
      actionDigest: digest(best.action), paths: summaries, ledger: forks.snapshot().ledgerDigest };
    return { ...decision, action: best.action, candidates: paths.map(path => path.steps[0]!.action) };
  }

  take(actionDigest: string, prefix: string, frame: string | null): Choice | undefined {
    const choice = this.#pending;
    this.#pending = undefined;
    if (choice?.actionDigest === actionDigest && choice.prefix === prefix && frame === this.#frame) return choice;
    this.reset();
    return undefined;
  }

  settle(choice: Choice | undefined, row: CausalFeedback, verified: boolean): void {
    if (!choice) return;
    this.#last = { ...choice, observed: row.observed };
    this.#planned++;
    this.#paths += choice.paths.length;
    this.#maxDepth = Math.max(this.#maxDepth, ...choice.paths.map(p => p.steps.length));
    if (row.observed === 'stale') return;
    if (choice.continuation === 'matched') this.#matched++;
    if (choice.continuation === 'replanned') this.#replanned++;
    this.#continuation = undefined;
    if (choice.mode === 'alternate') this.#alternates++;
    if (choice.mode === 'review') this.#reviews++;
    if (choice.mode === 'review') { this.#review = 'done'; return; }
    if (verified && row.physicalDispatches === 1 && row.observed === 'effect') {
      if (choice.mode === 'alternate') this.#recovered++;
      this.reset();
    } else if (verified && row.physicalDispatches === 1 && row.observed === 'unchanged' && this.#misses.size < 3) {
      this.#misses.add(choice.selected);
      this.#continuation = choice.paths[0]?.steps[1];
    } else {
      this.#review = 'needed';
    }
  }

  summary() {
    if (!this.#last) return undefined;
    return { planned: this.#planned, paths: this.#paths, alternates: this.#alternates,
      maxDepth: this.#maxDepth, matchedContinuations: this.#matched, replannedContinuations: this.#replanned,
      recoveredProgress: this.#recovered, reviews: this.#reviews, stops: this.#stops, last: structuredClone(this.#last) };
  }
}

export function isCausalChoiceAction(action: PolicyAction | undefined): boolean {
  return action !== undefined && (action.kind === 'click' || action.kind === 'type' || action.kind === 'drag' ||
    action.kind === 'hover' || action.kind === 'focus' ||
    action.kind === 'scroll' || action.kind === 'hotkey' || action.kind === 'switch_window') &&
    !action.recoveryBinding;
}
