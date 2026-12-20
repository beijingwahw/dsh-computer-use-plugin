// Frontier anticipatory policy tree.
//
// A predictive planner can know the shape of the next decision before the next
// frame arrives.  This sidecar compiles that one-step continuation into a
// bounded, single-use branch.  It is deliberately conservative.  A branch is
// usable only when the current screen type, goal digest, predecessor action,
// and live target identity all agree.  A mismatch consumes the branch and
// falls back to the normal policy path.
import { isFiniteNumber as finite } from '../dialects/numbers';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../dialects/canonical';
import { actionSignature } from './counterfactual';
import type { GoalSpec } from './goalState';
import type { PolicyAction, StepOutcome } from './policyEngine';
import type { PredictivePlannerResult } from './predictivePlanner';
import { normalizeText, quantizedScreenTypeOf } from './counterfactualUtil';
import type { SnapshotElement, WorldSnapshot } from './worldSnapshot';

export interface AnticipatoryPolicyTreeHistoryItem {
  action: PolicyAction;
  outcome: StepOutcome;
}

export interface AnticipatoryPolicyTreeArmInput {
  plan: PredictivePlannerResult;
  snapshot: WorldSnapshot;
  spec: GoalSpec;
  executedAction: PolicyAction;
  history: readonly AnticipatoryPolicyTreeHistoryItem[];
  now?: number;
}

export interface AnticipatoryPolicyTreeConsumeInput {
  snapshot: WorldSnapshot;
  spec: GoalSpec;
  history: readonly AnticipatoryPolicyTreeHistoryItem[];
  now?: number;
}

export interface AnticipatoryPolicyTreeHit {
  action: PolicyAction;
  actionSignature: string;
  sourceType: string;
  expectedType: string;
  predecessorSignature: string;
  ageMs: number;
}

export interface AnticipatoryPolicyTreeSnapshot {
  version: 1;
  secretSafe: true;
  armed: boolean;
  hits: number;
  misses: number;
  invalidations: number;
  digest: string;
}

export interface AnticipatoryPolicyTreePort {
  arm(input: AnticipatoryPolicyTreeArmInput): boolean;
  consume(input: AnticipatoryPolicyTreeConsumeInput): AnticipatoryPolicyTreeHit | null;
  invalidate(reason?: string): void;
  snapshot(): AnticipatoryPolicyTreeSnapshot;
}

interface TargetIdentity {
  label: string;
  role: string | null;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  center: { x: number; y: number };
}

interface Entry {
  sourceType: string;
  expectedType: string;
  goalDigest: string;
  specDigest: string;
  predecessorSignature: string;
  action: PolicyAction;
  actionSignature: string;
  target: TargetIdentity | null;
  armedAt: number;
}

const MAX_AGE_MS = 30_000;

function safeNow(value: unknown): number {
  return finite(value) && value >= 0 ? value : Date.now();
}

function digest(value: unknown): string {
  try {
    return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
  } catch {
    return '';
  }
}

function specDigest(spec: GoalSpec): string {
  return digest({
    goal: typeof spec?.goal === 'string' ? spec.goal : '',
    successCriteria: Array.isArray(spec?.successCriteria) ? spec.successCriteria : [],
    failureCriteria: Array.isArray(spec?.failureCriteria) ? spec.failureCriteria : [],
  });
}

function goalDigest(spec: GoalSpec): string {
  return digest({
    goal: typeof spec?.goal === 'string' ? spec.goal : '',
    successCriteria: Array.isArray(spec?.successCriteria) ? spec.successCriteria : [],
  });
}

function validBox(value: unknown): value is TargetIdentity['bbox'] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const box = value as Record<string, unknown>;
  return finite(box.x0) && finite(box.y0) && finite(box.x1) && finite(box.y1)
    && box.x1 >= box.x0 && box.y1 >= box.y0;
}

function validCenter(value: unknown): value is TargetIdentity['center'] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const center = value as Record<string, unknown>;
  return finite(center.x) && finite(center.y);
}

function sameNumber(a: number, b: number): boolean {
  return Object.is(a, b) || Math.abs(a - b) <= 0.0001;
}

function sameBox(a: TargetIdentity['bbox'], b: TargetIdentity['bbox']): boolean {
  return sameNumber(a.x0, b.x0) && sameNumber(a.y0, b.y0)
    && sameNumber(a.x1, b.x1) && sameNumber(a.y1, b.y1);
}

function sameCenter(a: TargetIdentity['center'], b: TargetIdentity['center']): boolean {
  return sameNumber(a.x, b.x) && sameNumber(a.y, b.y);
}

function targetOf(action: PolicyAction, elements: readonly SnapshotElement[]): TargetIdentity | null {
  const raw = action?.target;
  if (!raw || typeof raw !== 'object' || typeof raw.label !== 'string'
      || raw.label.trim() === '' || !validBox(raw.bbox) || !validCenter(raw.center)) return null;
  const label = normalizeText(raw.label);
  const sameLabel = elements.filter(element => normalizeText(element?.label) === label
    && validBox(element?.bbox) && validCenter(element?.center));
  const geometries = sameLabel.filter((element, index) => sameLabel.findIndex(other =>
    sameBox(other.bbox, element.bbox) && sameCenter(other.center, element.center)) === index);
  if (geometries.length > 1) return null;
  const matches = sameLabel.filter(element => sameBox(raw.bbox, element.bbox) && sameCenter(raw.center, element.center));
  if (matches.length > 1) return null;
  return {
    label,
    role: matches.length === 1 && typeof matches[0]?.role === 'string' && matches[0].role !== '' ? matches[0].role : null,
    bbox: { ...raw.bbox },
    center: { ...raw.center },
  };
}

function actionTargetMatches(target: TargetIdentity | null, action: PolicyAction, snapshot: WorldSnapshot): boolean {
  if (target === null) return action?.target === undefined;
  const raw = action?.target;
  if (!raw || typeof raw.label !== 'string' || !validBox(raw.bbox) || !validCenter(raw.center)) return false;
  if (normalizeText(raw.label) !== target.label || !sameBox(raw.bbox, target.bbox) || !sameCenter(raw.center, target.center)) return false;
  const sameLabel = (Array.isArray(snapshot?.elements) ? snapshot.elements : []).filter(element =>
    normalizeText(element?.label) === target.label && validBox(element?.bbox) && validCenter(element?.center));
  const geometries = sameLabel.filter((element, index) => sameLabel.findIndex(other =>
    sameBox(other.bbox, element.bbox) && sameCenter(other.center, element.center)) === index);
  if (geometries.length > 1) return false;
  const matches = sameLabel.filter(element => sameBox(element.bbox, target.bbox) && sameCenter(element.center, target.center)
    && (target.role === null || element.role === target.role));
  return matches.length === 1;
}

function sourceTypeOf(snapshot: WorldSnapshot): string {
  return quantizedScreenTypeOf(typeof snapshot?.dhash === 'string' ? snapshot.dhash : '');
}

function safeAction(value: unknown): value is PolicyAction {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const action = value as Partial<PolicyAction>;
  return typeof action.kind === 'string'
    && typeof action.rationale === 'string' && typeof action.expectedEffect === 'string'
    && (action.riskTier === 'benign' || action.riskTier === 'sensitive' || action.riskTier === 'destructive');
}

function publicDigest(entry: Entry | null): string {
  if (entry === null) return digest({ armed: false });
  return digest({
    sourceType: entry.sourceType,
    expectedType: entry.expectedType,
    goalDigest: entry.goalDigest,
    specDigest: entry.specDigest,
    predecessorSignature: entry.predecessorSignature,
    actionSignature: entry.actionSignature,
    target: entry.target === null ? null : {
      label: entry.target.label,
      role: entry.target.role,
      bbox: entry.target.bbox,
      center: entry.target.center,
    },
  });
}

export class AnticipatoryPolicyTree implements AnticipatoryPolicyTreePort {
  private entry: Entry | null = null;
  private hitCount = 0;
  private missCount = 0;
  private invalidationCount = 0;

  arm(input: AnticipatoryPolicyTreeArmInput): boolean {
    try {
      const plan = input?.plan;
      const path = Array.isArray(plan?.path) ? plan.path : [];
      const first = path[0];
      const continuation = path[1];
      const action = input?.executedAction;
      const sourceType = sourceTypeOf(input?.snapshot);
      if (!input || !plan || !safeAction(action) || !first || !continuation
          || first.modelBacked !== true || first.action !== plan.chosen
          || actionSignature(action) !== plan.chosenSignature
          || sourceType === '' || sourceType !== first.fromType
          || typeof continuation.fromType !== 'string' || continuation.fromType === ''
          || continuation.fromType === 'unknown'
          || continuation.fromType !== first.toType
          || !safeAction(continuation.action)) {
        return false;
      }
      const continuationSignature = actionSignature(continuation.action);
      const predecessorSignature = actionSignature(action);
      if (continuationSignature === '' || predecessorSignature === '') return false;
      const target = targetOf(continuation.action, Array.isArray(input.snapshot.elements) ? input.snapshot.elements : []);
      if (continuation.action.target !== undefined && target === null) return false;
      const history = Array.isArray(input.history) ? input.history : [];
      const last = history[history.length - 1];
      if (!last || actionSignature(last.action) !== predecessorSignature || last.outcome === 'error') return false;
      const armedAt = safeNow(input.now);
      this.entry = {
        sourceType: continuation.fromType,
        expectedType: typeof continuation.toType === 'string' ? continuation.toType : '',
        goalDigest: goalDigest(input.spec),
        specDigest: specDigest(input.spec),
        predecessorSignature,
        action: continuation.action,
        actionSignature: continuationSignature,
        target,
        armedAt,
      };
      return true;
    } catch {
      return false;
    }
  }

  consume(input: AnticipatoryPolicyTreeConsumeInput): AnticipatoryPolicyTreeHit | null {
    const entry = this.entry;
    this.entry = null;
    if (entry === null) return null;
    try {
      const now = safeNow(input?.now);
      const ageMs = Math.max(0, now - entry.armedAt);
      const history = Array.isArray(input?.history) ? input.history : [];
      const last = history[history.length - 1];
      const valid = ageMs <= MAX_AGE_MS
        && goalDigest(input.spec) === entry.goalDigest
        && specDigest(input.spec) === entry.specDigest
        && sourceTypeOf(input.snapshot) === entry.sourceType
        && !!last
        && last.outcome !== 'error'
        && actionSignature(last.action) === entry.predecessorSignature
        && actionTargetMatches(entry.target, entry.action, input.snapshot);
      if (!valid) {
        this.missCount += 1;
        return null;
      }
      this.hitCount += 1;
      return {
        action: entry.action,
        actionSignature: entry.actionSignature,
        sourceType: entry.sourceType,
        expectedType: entry.expectedType,
        predecessorSignature: entry.predecessorSignature,
        ageMs,
      };
    } catch {
      this.missCount += 1;
      return null;
    }
  }

  invalidate(_reason?: string): void {
    if (this.entry !== null) this.invalidationCount += 1;
    this.entry = null;
  }

  snapshot(): AnticipatoryPolicyTreeSnapshot {
    const entry = this.entry;
    return {
      version: 1,
      secretSafe: true,
      armed: entry !== null,
      hits: this.hitCount,
      misses: this.missCount,
      invalidations: this.invalidationCount,
      digest: publicDigest(entry),
    };
  }
}

