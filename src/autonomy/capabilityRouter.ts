// Frontier Hybrid Capability Router: deterministic, bounded capability selection
// and conservative action rewriting. It never executes tools and never replaces
// constitution, approval, freshness, surface, lifecycle, or final-state gates.
import { isRecord } from '../dialects/recordShape';
import { compareText as compareCodePoints } from '../dialects/textOrder';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import type { GoalSpec } from './goalState';
import type { PolicyAction } from './policyEngine';
import type { SnapshotElement, WorldSnapshot } from './worldSnapshot';
import { isFileSelectionCriterion } from './criteriaEval';
import { CAPABILITY_KINDS, type CapabilityKind } from './capabilityKinds';

export { CAPABILITY_KINDS, type CapabilityKind } from './capabilityKinds';

export interface CapabilityDescriptor {
  kind: CapabilityKind;
  available: boolean;
  supportedKinds: readonly string[];
  /** Relative interaction cost in [0,1]; lower is cheaper. */
  cost: number;
  /** Structural verification strength in [0,1]. */
  reliability: number;
  sideEffect: boolean;
  verifiable: boolean;
  reason: string;
}

export interface CapabilityCandidate {
  capability: CapabilityKind;
  available: boolean;
  score: number;
  reason: string;
}

export interface CapabilityCheck {
  id: string;
  status: 'pass' | 'fail' | 'skip';
  detail: string;
}

export interface CapabilityRoute {
  selected: CapabilityKind;
  action: PolicyAction;
  rewritten: boolean;
  reason: string;
  score: number;
  candidates: CapabilityCandidate[];
  checks: CapabilityCheck[];
  /** Secret-safe binding to the exact perception used for a rewritten route. */
  snapshotBinding?: {
    dhash: string | null;
    takenAt: number;
    targetDigest: string;
  };
  /** Digest of the sanitized capability declarations used for a rewritten route. */
  capabilityBinding?: {
    digest: string;
  };
  /** Digest of the criterion that authorized a rewritten route. */
  criterionBinding?: {
    digest: string;
  };
}

/** Secret-safe public projection; raw routed actions never enter policy context or tool anchors. */
export interface CapabilityRouteActionSummary {
  kind: PolicyAction['kind'];
  riskTier: PolicyAction['riskTier'];
  target?: {
    bbox: { x0: number; y0: number; x1: number; y1: number };
    center: { x: number; y: number };
    labelLength: number;
  };
  payloadKeys: string[];
  payloadFlags: {
    text: boolean;
    filePath: boolean;
    value: boolean;
    checked: boolean;
    approvalToken: boolean;
  };
}

export interface CapabilityRouteSummary {
  selected: CapabilityKind;
  rewritten: boolean;
  reasonCode: 'structured-choice-rewrite' | 'file-selection-escalation' | 'structured-payload-retained' | 'original-action-retained' | 'router-error-original-retained';
  score: number;
  action: CapabilityRouteActionSummary;
  candidates: Array<{ capability: CapabilityKind; available: boolean; score: number }>;
  checks: Array<{ id: string; status: CapabilityCheck['status'] }>;
  snapshotBinding?: {
    dhash: string | null;
    takenAt: number;
    targetDigest: string;
  };
  capabilityBinding?: {
    digest: string;
  };
  criterionBinding?: {
    digest: string;
  };
}

export interface CapabilityRouteRequest {
  action: PolicyAction;
  snapshot?: WorldSnapshot | null;
  spec?: GoalSpec | null;
  criterion?: string | null;
  capabilities: readonly CapabilityDescriptor[];
}

export interface CapabilityRouterPort {
  route(request: CapabilityRouteRequest): CapabilityRoute;
}

const KIND_SET = new Set<CapabilityKind>(CAPABILITY_KINDS);
const MAX_CRITERION_CHARS = 2_000;
const MAX_FIELD_CHARS = 128;
const MAX_VALUE_CHARS = 500;

export interface CapabilityChoiceCriterion {
  kind: 'select' | 'checkbox' | 'radio';
  field: string;
  value: string;
  checked?: boolean;
}

function clip(value: unknown, max = 256): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function fold(value: unknown): string {
  return clip(value, MAX_FIELD_CHARS).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function clamp01(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
}

function cleanValue(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > MAX_VALUE_CHARS || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function cleanField(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > MAX_FIELD_CHARS || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function cloneAction(action: PolicyAction): PolicyAction {
  return {
    ...action,
    ...(action.target ? {
      target: {
        ...action.target,
        bbox: { ...action.target.bbox },
        center: { ...action.target.center },
      },
    } : {}),
    ...(action.payload ? { payload: { ...action.payload } } : {}),
  };
}

function actionSummary(action: PolicyAction): CapabilityRouteActionSummary {
  const payload = action.payload && typeof action.payload === 'object' && !Array.isArray(action.payload)
    ? action.payload as Record<string, unknown>
    : {};
  const keys = Object.keys(payload).sort(compareCodePoints);
  const target = action.target;
  return {
    kind: action.kind,
    riskTier: action.riskTier,
    ...(target && [target.bbox.x0, target.bbox.y0, target.bbox.x1, target.bbox.y1, target.center.x, target.center.y].every(Number.isFinite)
      ? {
          target: {
            bbox: { x0: target.bbox.x0, y0: target.bbox.y0, x1: target.bbox.x1, y1: target.bbox.y1 },
            center: { x: target.center.x, y: target.center.y },
            labelLength: typeof target.label === 'string' ? target.label.length : 0,
          },
        }
      : {}),
    payloadKeys: keys.filter(key => /^[a-z][a-z0-9_]{0,63}$/i.test(key)).slice(0, 64),
    payloadFlags: {
      text: hasOwn(payload, 'text'),
      filePath: hasOwn(payload, 'filePath'),
      value: hasOwn(payload, 'value'),
      checked: hasOwn(payload, 'checked'),
      approvalToken: ['approval_token', 'token', 'secret', 'password'].some(key => hasOwn(payload, key)),
    },
  };
}

function routeReasonCode(route: CapabilityRoute): CapabilityRouteSummary['reasonCode'] {
  if (route.checks.some(item => item.id === 'router-error' && item.status === 'fail')) return 'router-error-original-retained';
  if (route.rewritten && route.selected === 'web-dom') return 'structured-choice-rewrite';
  if (route.rewritten && route.selected === 'file') return 'file-selection-escalation';
  if (!route.rewritten && route.selected === 'web-dom') return 'structured-payload-retained';
  return 'original-action-retained';
}

/** Secret-safe projection for policy context, results, and tool anchors. */
export function summarizeCapabilityRoute(route: CapabilityRoute): CapabilityRouteSummary {
  return {
    selected: route.selected,
    rewritten: route.rewritten === true,
    reasonCode: routeReasonCode(route),
    score: typeof route.score === 'number' && Number.isFinite(route.score) ? Math.max(-1, Math.min(1, route.score)) : 0,
    action: actionSummary(route.action),
    candidates: Array.isArray(route.candidates)
      ? route.candidates.slice(0, 32).map(candidate => ({
          capability: candidate.capability,
          available: candidate.available === true,
          score: typeof candidate.score === 'number' && Number.isFinite(candidate.score) ? Math.max(-1, Math.min(1, candidate.score)) : 0,
        }))
      : [],
    checks: Array.isArray(route.checks)
      ? route.checks.slice(0, 64).map(item => ({ id: clip(item.id, 64), status: item.status }))
      : [],
    ...(route.snapshotBinding ? { snapshotBinding: { ...route.snapshotBinding } } : {}),
    ...(route.capabilityBinding ? { capabilityBinding: { ...route.capabilityBinding } } : {}),
    ...(route.criterionBinding ? { criterionBinding: { ...route.criterionBinding } } : {}),
  };
}

function validTarget(target: unknown): target is NonNullable<PolicyAction['target']> {
  if (!isRecord(target) || typeof target.label !== 'string' || target.label.length > 512) return false;
  if (!isRecord(target.bbox) || !isRecord(target.center)) return false;
  return [target.bbox.x0, target.bbox.y0, target.bbox.x1, target.bbox.y1, target.center.x, target.center.y]
    .every(value => typeof value === 'number' && Number.isFinite(value));
}

function validAction(action: unknown): action is PolicyAction {
  if (!isRecord(action) || typeof action.kind !== 'string' || action.kind.length === 0 || action.kind.length > 64) return false;
  if (action.riskTier !== 'benign' && action.riskTier !== 'sensitive' && action.riskTier !== 'destructive') return false;
  if (typeof action.rationale !== 'string' || action.rationale.length > 2_000) return false;
  if (typeof action.expectedEffect !== 'string' || action.expectedEffect.length > 2_000) return false;
  if (typeof action.utility !== 'number' || !Number.isFinite(action.utility) || action.utility < 0 || action.utility > 1) return false;
  if (action.target !== undefined && !validTarget(action.target)) return false;
  if (action.payload !== undefined && (!isRecord(action.payload) || Object.keys(action.payload).length > 64)) return false;
  return true;
}

function validRouteShape(route: unknown): route is CapabilityRoute {
  if (!isRecord(route) || typeof route.selected !== 'string' || !KIND_SET.has(route.selected as CapabilityKind)) return false;
  if (typeof route.rewritten !== 'boolean' || typeof route.reason !== 'string' || route.reason.length > 512) return false;
  if (typeof route.score !== 'number' || !Number.isFinite(route.score)) return false;
  if (!Array.isArray(route.candidates) || route.candidates.length > 32 || !Array.isArray(route.checks) || route.checks.length > 64) return false;
  if (!validAction(route.action)) return false;
  if (route.snapshotBinding !== undefined) {
    const binding = route.snapshotBinding;
    if (!isRecord(binding) || Object.keys(binding).some(key => !['dhash', 'takenAt', 'targetDigest'].includes(key)) ||
        (binding.dhash !== null && (typeof binding.dhash !== 'string' || binding.dhash.length > 128)) ||
        typeof binding.takenAt !== 'number' || !Number.isFinite(binding.takenAt) ||
        typeof binding.targetDigest !== 'string' || !/^[0-9a-f]{64}$/.test(binding.targetDigest)) return false;
  }
  if (route.capabilityBinding !== undefined) {
    const binding = route.capabilityBinding;
    if (!isRecord(binding) || Object.keys(binding).some(key => key !== 'digest') ||
        typeof binding.digest !== 'string' || !/^[0-9a-f]{64}$/.test(binding.digest)) return false;
  }
  if (route.criterionBinding !== undefined) {
    const binding = route.criterionBinding;
    if (!isRecord(binding) || Object.keys(binding).some(key => key !== 'digest') ||
        typeof binding.digest !== 'string' || !/^[0-9a-f]{64}$/.test(binding.digest)) return false;
  }
  for (const candidate of route.candidates) {
    if (!isRecord(candidate) || typeof candidate.capability !== 'string' || !KIND_SET.has(candidate.capability as CapabilityKind)) return false;
    if (typeof candidate.available !== 'boolean' || typeof candidate.score !== 'number' || !Number.isFinite(candidate.score)) return false;
    if (typeof candidate.reason !== 'string' || candidate.reason.length > 256) return false;
  }
  for (const item of route.checks) {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id.length > 64) return false;
    if (item.status !== 'pass' && item.status !== 'fail' && item.status !== 'skip') return false;
    if (typeof item.detail !== 'string' || item.detail.length > 512) return false;
  }
  return true;
}

function snapshotBinding(action: PolicyAction, snapshot: WorldSnapshot | null | undefined, element: SnapshotElement | null): CapabilityRoute['snapshotBinding'] {
  if (!snapshot || typeof snapshot.takenAt !== 'number' || !Number.isFinite(snapshot.takenAt)) return undefined;
  const target = action.target;
  const material = JSON.stringify({
    target: target ? {
      label: target.label,
      bbox: target.bbox,
      center: target.center,
    } : null,
    role: element?.role ?? 'unknown',
    elementBbox: element?.bbox ?? null,
  });
  return {
    dhash: typeof snapshot.dhash === 'string' ? snapshot.dhash.slice(0, 128) : null,
    takenAt: snapshot.takenAt,
    targetDigest: createHash('sha256').update(material, 'utf8').digest('hex'),
  };
}

function bindingMatches(action: PolicyAction, route: CapabilityRoute, snapshot: WorldSnapshot | null | undefined): boolean {
  if (!snapshot || route.snapshotBinding === undefined) return true;
  const element = resolveTargetElement(action, snapshot);
  const expected = snapshotBinding(action, snapshot, element);
  return expected !== undefined && isDeepStrictEqual(route.snapshotBinding, expected);
}

function supports(descriptor: CapabilityDescriptor | undefined, kind: string): boolean {
  return descriptor?.available === true && descriptor.supportedKinds.includes(kind);
}

function capabilityDigest(capabilities: readonly CapabilityDescriptor[]): string {
  const canonical = capabilities.map(capability => ({
    kind: capability.kind,
    available: capability.available === true,
    supportedKinds: [...new Set(capability.supportedKinds)].sort(compareCodePoints),
    cost: clamp01(capability.cost, 1),
    reliability: clamp01(capability.reliability, 0),
    sideEffect: capability.sideEffect === true,
    verifiable: capability.verifiable === true,
  })).sort((a, b) => compareCodePoints(a.kind, b.kind));
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

function capabilityBinding(capabilities: readonly CapabilityDescriptor[]): CapabilityRoute['capabilityBinding'] {
  return { digest: capabilityDigest(capabilities) };
}

function criterionDigest(criterion: string | null): string {
  const normalized = typeof criterion === 'string' ? criterion.normalize('NFKC').trim().slice(0, MAX_CRITERION_CHARS) : '';
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function criterionBinding(criterion: string | null): CapabilityRoute['criterionBinding'] {
  return { digest: criterionDigest(criterion) };
}

function safeChoicePayloadRewrite(original: PolicyAction, routed: PolicyAction): boolean {
  if (original.kind !== 'click' || routed.kind !== 'click') return false;
  if (routed.riskTier !== original.riskTier || !isDeepStrictEqual(routed.target, original.target)) return false;
  if (routed.rationale !== original.rationale || routed.expectedEffect !== original.expectedEffect || routed.utility !== original.utility) return false;
  const before = original.payload ?? {};
  const after = routed.payload ?? {};
  for (const [key, value] of Object.entries(before)) {
    if (!Object.hasOwn(after, key) || !isDeepStrictEqual(after[key], value)) return false;
  }
  const added = Object.keys(after).filter(key => !Object.hasOwn(before, key));
  if (added.length === 0 || added.some(key => key !== 'value' && key !== 'checked')) return false;
  if (added.includes('value') && (typeof after.value !== 'string' || after.value.length === 0 || after.value.length > MAX_VALUE_CHARS)) return false;
  if (added.includes('checked') && typeof after.checked !== 'boolean') return false;
  return true;
}

function safeFileEscalation(original: PolicyAction, routed: PolicyAction): boolean {
  if (original.kind !== 'click' || routed.kind !== 'escalate' || routed.riskTier !== original.riskTier || routed.target !== undefined) return false;
  const payload = routed.payload ?? {};
  const keys = Object.keys(payload);
  if (keys.length !== 2 || !Object.hasOwn(payload, 'criterion') || !Object.hasOwn(payload, 'reason')) return false;
  return typeof payload.criterion === 'string' && payload.criterion.length <= MAX_CRITERION_CHARS &&
    payload.reason === 'file-selection-requires-host-tutorial';
}

/** Validate an injected router result before it can affect dispatch or public audit state. */
export function isSafeCapabilityRoute(
  original: PolicyAction,
  route: unknown,
  capabilities?: readonly CapabilityDescriptor[],
  criterion?: string | null,
): route is CapabilityRoute {
  // Historical callers do not carry a snapshot. Keep their structural check
  // while production autonomy uses the stronger snapshot-bound entry point.
  return validateCapabilityRoute(original, route, undefined, capabilities, criterion);
}

/** Validate a route and, when supplied, bind it to the exact perception used to create it. */
export function isSafeCapabilityRouteAtSnapshot(
  original: PolicyAction,
  route: unknown,
  snapshot?: WorldSnapshot | null,
  capabilities?: readonly CapabilityDescriptor[],
  criterion?: string | null,
): route is CapabilityRoute {
  return validateCapabilityRoute(original, route, snapshot, capabilities, criterion);
}

function validateCapabilityRoute(
  original: PolicyAction,
  route: unknown,
  snapshot?: WorldSnapshot | null,
  capabilities?: readonly CapabilityDescriptor[],
  criterion?: string | null,
): route is CapabilityRoute {
  if (!validAction(original) || !validRouteShape(route)) return false;
  if (!bindingMatches(original, route, snapshot)) return false;
  if (capabilities !== undefined && route.rewritten && route.capabilityBinding?.digest !== capabilityDigest(sanitizeCapabilities(capabilities))) return false;
  if (criterion !== undefined && route.rewritten && route.criterionBinding?.digest !== criterionDigest(criterion)) return false;
  if (!route.rewritten) return isDeepStrictEqual(route.action, original);
  if (snapshot !== undefined && (route.selected === 'web-dom' || route.selected === 'file') && route.snapshotBinding === undefined) return false;
  if (route.action.kind === original.kind) {
    return route.selected === 'web-dom' && safeChoicePayloadRewrite(original, route.action);
  }
  return route.selected === 'file' && safeFileEscalation(original, route.action);
}

function defaultRoute(
  action: PolicyAction,
  reason: string,
  candidates: CapabilityCandidate[],
  checks: CapabilityCheck[],
  selected: CapabilityKind = 'gui',
  snapshotBindingValue?: CapabilityRoute['snapshotBinding'],
  capabilityBindingValue?: CapabilityRoute['capabilityBinding'],
  criterionBindingValue?: CapabilityRoute['criterionBinding'],
): CapabilityRoute {
  const chosen = candidates.find(candidate => candidate.capability === selected) ?? null;
  return {
    selected,
    action: cloneAction(action),
    rewritten: false,
    reason: clip(reason, 512),
    score: chosen?.score ?? 0,
    candidates,
    checks,
    ...(snapshotBindingValue ? { snapshotBinding: snapshotBindingValue } : {}),
    ...(capabilityBindingValue ? { capabilityBinding: capabilityBindingValue } : {}),
    ...(criterionBindingValue ? { criterionBinding: criterionBindingValue } : {}),
  };
}

function parseCapabilityChoiceCriterion(raw: unknown): CapabilityChoiceCriterion | null {
  if (typeof raw !== 'string' || raw.length > MAX_CRITERION_CHARS || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  const text = raw.normalize('NFKC').trim();
  let match: RegExpMatchArray | null = null;

  match = /^(select|choose)\s+(.+?)\s*=\s*(.+)$/i.exec(text);
  if (match) {
    const field = cleanField(match[2] ?? '');
    const value = cleanValue(match[3] ?? '');
    return field && value ? { kind: 'select', field, value } : null;
  }

  match = /^(checkbox|check)\s+(.+?)\s*=\s*(yes|no|true|false|on|off)$/i.exec(text);
  if (match) {
    const field = cleanField(match[2] ?? '');
    const token = (match[3] ?? '').toLowerCase();
    const checked = token === 'yes' || token === 'true' || token === 'on';
    return field ? { kind: 'checkbox', field, value: token, checked } : null;
  }

  match = /^radio\s+(.+?)\s*=\s*(.+)$/i.exec(text);
  if (match) {
    const field = cleanField(match[1] ?? '');
    const value = cleanValue(match[2] ?? '');
    return field && value ? { kind: 'radio', field, value, checked: true } : null;
  }

  match = /^(选择|选取)\s*(.+?)\s*(?:=|为)\s*(.+)$/.exec(text);
  if (match) {
    const field = cleanField(match[2] ?? '');
    const value = cleanValue(match[3] ?? '');
    return field && value ? { kind: 'select', field, value } : null;
  }

  match = /^(勾选|取消勾选)\s*(.+)$/.exec(text);
  if (match) {
    const field = cleanField(match[2] ?? '');
    return field ? { kind: 'checkbox', field, value: 'on', checked: match[1] === '勾选' } : null;
  }

  return null;
}

function sameNumber(a: unknown, b: unknown): boolean {
  return typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6;
}

function sameTargetGeometry(action: PolicyAction, element: SnapshotElement): boolean {
  const bbox = action.target?.bbox;
  if (!bbox) return false;
  return sameNumber(bbox.x0, element.bbox.x0) && sameNumber(bbox.y0, element.bbox.y0) &&
    sameNumber(bbox.x1, element.bbox.x1) && sameNumber(bbox.y1, element.bbox.y1);
}

function resolveTargetElement(action: PolicyAction, snapshot: WorldSnapshot | null | undefined): SnapshotElement | null {
  const label = fold(action.target?.label);
  if (label === '' || !snapshot || !Array.isArray(snapshot.elements)) return null;
  const matches = snapshot.elements.filter(element => fold(element?.label) === label);
  if (matches.length === 1) return matches[0] ?? null;
  if (matches.length > 1) {
    const geometric = matches.filter(element => sameTargetGeometry(action, element));
    if (geometric.length === 1) return geometric[0] ?? null;
  }
  return null;
}

function roleFamily(role: unknown): 'select' | 'checkbox' | 'radio' | null {
  const normalized = clip(role, 32).toLowerCase();
  if (normalized === 'select' || normalized === 'combobox') return 'select';
  if (normalized === 'checkbox') return 'checkbox';
  if (normalized === 'radio' || normalized === 'radiobutton') return 'radio';
  return null;
}

function hasOwn(record: Record<string, unknown> | undefined, key: string): boolean {
  return record !== undefined && Object.hasOwn(record, key);
}

function structuredPayload(action: PolicyAction): 'choice' | 'file' | null {
  const payload = action.payload;
  if (hasOwn(payload, 'filePath')) return 'file';
  if (hasOwn(payload, 'value') || hasOwn(payload, 'checked')) return 'choice';
  return null;
}

function capabilityScore(capability: CapabilityDescriptor): number {
  const reliability = clamp01(capability.reliability, 0);
  const cost = clamp01(capability.cost, 1);
  const score = reliability * 0.55 - cost * 0.25 + (capability.verifiable ? 0.15 : 0) - (capability.sideEffect ? 0.05 : 0);
  return Math.round(score * 1000) / 1000;
}

function sanitizeCapabilities(input: readonly CapabilityDescriptor[]): CapabilityDescriptor[] {
  if (!Array.isArray(input)) return [];
  const out: CapabilityDescriptor[] = [];
  const seen = new Set<CapabilityKind>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || !KIND_SET.has(raw.kind) || seen.has(raw.kind)) continue;
    seen.add(raw.kind);
    out.push({
      kind: raw.kind,
      available: raw.available === true,
      supportedKinds: Array.isArray(raw.supportedKinds) ? raw.supportedKinds.filter((kind: unknown): kind is string => typeof kind === 'string').slice(0, 32) : [],
      cost: clamp01(raw.cost, 1),
      reliability: clamp01(raw.reliability, 0),
      sideEffect: raw.sideEffect === true,
      verifiable: raw.verifiable === true,
      reason: clip(raw.reason, 256),
    });
  }
  return out;
}

function candidateList(capabilities: readonly CapabilityDescriptor[]): CapabilityCandidate[] {
  return capabilities.map(capability => ({
    capability: capability.kind,
    available: capability.available,
    score: capabilityScore(capability),
    reason: clip(capability.reason, 256),
  })).sort((a, b) => b.score - a.score || compareCodePoints(a.capability, b.capability));
}

function check(id: string, status: CapabilityCheck['status'], detail: string): CapabilityCheck {
  return { id, status, detail: clip(detail, 512) };
}

/** Pure, deterministic router. Malformed input fails soft to the original GUI action. */
function routeCapability(request: CapabilityRouteRequest): CapabilityRoute {
  const fallbackAction = request?.action && typeof request.action === 'object'
    ? request.action
    : ({ kind: 'declare', rationale: 'invalid capability route request', expectedEffect: 'none', utility: 0, riskTier: 'benign' } as PolicyAction);
  const capabilities = sanitizeCapabilities(request?.capabilities);
  const candidates = candidateList(capabilities);
  const byKind = new Map(capabilities.map(capability => [capability.kind, capability]));
  const requestedCriterion = typeof request?.criterion === 'string'
    ? request.criterion
    : typeof fallbackAction.payload?.criterion === 'string'
      ? fallbackAction.payload.criterion
      : null;
  const checks: CapabilityCheck[] = [check('action-valid', 'pass', 'policy action accepted')];

  try {
    const payloadKind = structuredPayload(fallbackAction);
    if (payloadKind !== null) {
      const webDom = byKind.get('web-dom');
      checks.push(check('structured-payload', 'pass', payloadKind === 'file' ? 'exact filePath payload retained' : 'choice payload retained'));
      checks.push(webDom?.available
        ? check('web-dom-available', 'pass', 'structured browser driver is present')
        : check('web-dom-available', 'fail', 'structured browser driver is absent; runtime must fail closed'));
      checks.push(supports(webDom, fallbackAction.kind)
        ? check('web-dom-support', 'pass', `${fallbackAction.kind} is supported by the browser driver`)
        : check('web-dom-support', 'fail', `${fallbackAction.kind} is not supported by the browser driver`));
      return defaultRoute(fallbackAction, 'structured payload retained without pixel fallback', candidates, checks, 'web-dom');
    }

    const criterion = typeof request.criterion === 'string'
      ? request.criterion
      : typeof fallbackAction.payload?.criterion === 'string'
        ? fallbackAction.payload.criterion
        : '';
    const clippedCriterion = criterion.slice(0, MAX_CRITERION_CHARS);

    if (fallbackAction.kind === 'click' && isFileSelectionCriterion(clippedCriterion)) {
      const file = byKind.get('file');
      const escalated: PolicyAction = {
        kind: 'escalate',
        payload: { criterion: clippedCriterion, reason: 'file-selection-requires-host-tutorial' },
        rationale: '文件选择判据只能由宿主教程绑定精确 filePath，策略不得自选本地路径或退化为像素点击',
        expectedEffect: '宿主提供有效教程文件绑定后重新规划；否则停止派发',
        utility: 0.4,
        riskTier: fallbackAction.riskTier,
      };
      checks.push(check('file-selection', 'pass', 'file-selection criterion detected'));
      checks.push(file?.available
        ? check('file-capability', 'pass', 'host tutorial file binding is present')
        : check('file-capability', 'fail', 'host tutorial file binding is absent; escalation required'));
      checks.push(supports(file, 'escalate')
        ? check('file-support', 'pass', 'file capability supports the escalation boundary')
        : check('file-support', 'fail', 'file capability does not support the escalation boundary'));
      return {
        selected: 'file',
        action: escalated,
        rewritten: true,
        reason: 'file selection requires an exact host-authorized path; pixel fallback is forbidden',
        score: file ? capabilityScore(file) : 0,
        candidates,
        checks,
        snapshotBinding: snapshotBinding(fallbackAction, request.snapshot, resolveTargetElement(fallbackAction, request.snapshot)),
        capabilityBinding: capabilityBinding(capabilities),
        criterionBinding: criterionBinding(requestedCriterion),
      };
    }

    if (fallbackAction.kind === 'click') {
      const element = resolveTargetElement(fallbackAction, request.snapshot);
      const parsed = parseCapabilityChoiceCriterion(clippedCriterion);
      const role = roleFamily(element?.role);
      checks.push(element
        ? check('target-unique', 'pass', 'target resolves to one snapshot element')
        : check('target-unique', 'fail', 'target is absent or ambiguous'));
      checks.push(parsed
        ? check('criterion-parsed', 'pass', `parsed ${parsed.kind} criterion`)
        : check('criterion-parsed', 'skip', 'criterion is not a supported choice dialect'));
      if (element && parsed && role !== null) {
        checks.push(fold(parsed.field) === fold(element.label)
          ? check('field-match', 'pass', 'criterion field exactly matches the target label')
          : check('field-match', 'fail', 'criterion field does not match the target label'));
        checks.push(parsed.kind === role
          ? check('role-match', 'pass', 'criterion kind matches the target role')
          : check('role-match', 'fail', 'criterion kind conflicts with the target role'));
        const webDom = byKind.get('web-dom');
        checks.push(supports(webDom, fallbackAction.kind)
          ? check('web-dom-support', 'pass', `${fallbackAction.kind} is supported by the browser driver`)
          : check('web-dom-support', 'fail', `${fallbackAction.kind} is not supported by the browser driver`));
        if (fold(parsed.field) === fold(element.label) && parsed.kind === role && supports(webDom, fallbackAction.kind)) {
          const payload: Record<string, unknown> = { ...(fallbackAction.payload ?? {}) };
          if (parsed.kind === 'select') payload.value = parsed.value;
          if (parsed.kind === 'checkbox') {
            payload.value = parsed.value;
            payload.checked = parsed.checked === true;
          }
          if (parsed.kind === 'radio') {
            payload.value = parsed.value;
            payload.checked = true;
          }
          const rewritten = cloneAction(fallbackAction);
          rewritten.payload = payload;
          checks.push(check('web-dom-available', 'pass', 'structured browser driver is present'));
          checks.push(check('risk-preserved', 'pass', `risk tier remains ${rewritten.riskTier}`));
          return {
            selected: 'web-dom',
            action: rewritten,
            rewritten: true,
            reason: `${parsed.kind} intent routed to verified browser DOM control`,
            score: webDom ? capabilityScore(webDom) : 0,
            candidates,
            checks,
            snapshotBinding: snapshotBinding(fallbackAction, request.snapshot, element),
            capabilityBinding: capabilityBinding(capabilities),
            criterionBinding: criterionBinding(requestedCriterion),
          };
        }
        checks.push(webDom?.available
          ? check('web-dom-available', 'pass', 'structured browser driver is present')
          : check('web-dom-available', 'fail', 'structured browser driver is absent; GUI action retained'));
      }
    }

    checks.push(check('default-gui', 'pass', 'no safer structured rewrite matched; original action retained'));
    return defaultRoute(fallbackAction, 'no conservative structured rewrite matched', candidates, checks, 'gui');
  } catch (error) {
    checks.push(check('router-error', 'fail', error instanceof Error ? error.message : String(error)));
    return defaultRoute(fallbackAction, 'capability routing failed; original action retained', candidates, checks, 'gui');
  }
}

export class CapabilityRouterMachine implements CapabilityRouterPort {
  route(request: CapabilityRouteRequest): CapabilityRoute {
    return routeCapability(request);
  }
}
