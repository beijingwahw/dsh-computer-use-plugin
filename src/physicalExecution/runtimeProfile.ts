// src/physicalExecution/runtimeProfile.ts
// Frontier Cross-Platform Runtime：把 /v1/health 的声明事实规范化为确定性运行时画像。
// 纯核不发请求、不读 process.platform、不持有密钥；派发裁决只依赖显式 health 事实。
import { isRecord } from '../dialects/recordShape';
import type {
  Capability, HealthInfo, PhysicalExecutionFeature,
} from './contracts.js';
import { ALL_CAPS, isCanonicalNativeWindowId } from './contracts.js';
import { parseSurfaceId, type SurfaceSpec } from '../physicalBackend.surface.js';

export type RuntimePlatform = 'win32' | 'linux' | 'darwin';
export type NativeWindowFamily = 'win32' | 'x11' | 'macos';
export type RuntimePixelDomain = 'physical' | 'logical' | 'unknown';

export type RuntimeProfileIssue =
  | 'invalid-status'
  | 'invalid-platform'
  | 'invalid-capabilities'
  | 'unknown-capability'
  | 'invalid-features'
  | 'unknown-feature'
  | 'invalid-feature-value'
  | 'invalid-screen'
  | 'screen-unavailable'
  | 'invalid-switch-window-method'
  | 'invalid-screenshot-transport'
  | 'invalid-ui-funnel'
  | 'invalid-surfaces'
  | 'invalid-surface-entry'
  | 'surface-list-truncated'
  | 'invalid-controllers'
  | 'invalid-pixel-domain'
  | 'invalid-auth';

export interface RuntimeProfile {
  platform: RuntimePlatform | null;
  windowFamily: NativeWindowFamily | null;
  screen: { width: number; height: number } | null;
  capabilities: Capability[];
  features: Partial<Record<PhysicalExecutionFeature, true>>;
  switchWindowMethod: 'native' | 'hotkey_only' | 'unavailable';
  screenshotTransport: 'shm' | 'mmap-file' | 'base64';
  uiFunnel: {
    l1Tree: boolean;
    l2Ocr: boolean;
    l3Vlm: string;
    l3Arbitration: boolean;
  };
  surfaces: {
    host: number[];
    android: string[];
    androidProbed: boolean;
    inventoryKnown: boolean;
    androidController: 'present' | 'absent' | 'unknown';
  };
  pixelDomain: RuntimePixelDomain;
  auth: {
    pidAttestation: boolean;
    capabilityToken: boolean;
    attestationMode: string | null;
  };
  valid: boolean;
  issues: RuntimeProfileIssue[];
}

export type RuntimeRouteIssue =
  | 'invalid-profile'
  | 'invalid-surface'
  | 'surface-feature-unavailable'
  | 'surface-not-declared'
  | 'android-unavailable'
  | 'invalid-window-id'
  | 'window-family-mismatch'
  | 'window-switch-unavailable'
  | 'expected-window-unsupported'
  | 'expected-window-feature-unavailable'
  | 'ui-tree-surface-unsupported'
  | 'ui-tree-window-unsupported'
  | 'ui-tree-source-unsupported'
  | 'android-modifiers-unsupported'
  | 'android-geometry-unsupported'
  | 'android-value-verification-unsupported'
  | 'android-hover-unsupported'
  | 'feature-unavailable'
  | 'invalid-atomic-verb';

export type RuntimeEndpointDecision =
  | { ok: true; surface?: string; windowId?: string }
  | { ok: false; issue: RuntimeRouteIssue };

export const RUNTIME_PROFILE_MAX_SURFACES = 256;
export const RUNTIME_PROFILE_MAX_ISSUES = 32;
export const RUNTIME_PROFILE_MAX_LABEL_CHARS = 64;

const KNOWN_CAPABILITIES = new Set<string>(ALL_CAPS);
const KNOWN_FEATURES: readonly PhysicalExecutionFeature[] = [
  'double_click', 'pointer_modifiers', 'expected_geometry',
  'expected_window_identity', 'expected_control_identity', 'region_hash_v2', 'frame_evidence_hash', 'click_frame_check', 'frame_text',
  'surface_routing', 'display_selection', 'atomic_dry_run',
  'atomic_deadline', 'input_holds', 'effective_hotkey_snapshot',
  'ui_tree_source', 'ui_tree_surface', 'uia_value_verification', 'guarded_edit', 'guarded_edit_anchor',
];
const KNOWN_FEATURE_SET = new Set<string>(KNOWN_FEATURES);
const ATOMIC_VERBS = new Set<string>([
  'click_mouse', 'scroll_page', 'press_hotkey', 'type_text', 'drag_mouse',
]);

function cleanLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > RUNTIME_PROFILE_MAX_LABEL_CHARS) return null;
  return /[\u0000-\u001f\u007f]/.test(trimmed) ? null : trimmed;
}

function windowFamilyOf(platform: RuntimePlatform): NativeWindowFamily {
  return platform === 'win32' ? 'win32' : platform === 'linux' ? 'x11' : 'macos';
}

function cloneProfile(profile: RuntimeProfile): RuntimeProfile {
  return {
    ...profile,
    screen: profile.screen ? { ...profile.screen } : null,
    capabilities: [...profile.capabilities],
    features: { ...profile.features },
    uiFunnel: { ...profile.uiFunnel },
    surfaces: {
      host: [...profile.surfaces.host],
      android: [...profile.surfaces.android],
      androidProbed: profile.surfaces.androidProbed,
      inventoryKnown: profile.surfaces.inventoryKnown,
      androidController: profile.surfaces.androidController,
    },
    auth: { ...profile.auth },
    issues: [...profile.issues],
  };
}

/** 规范化 health；永不抛错。坏关键字段使 valid=false，消费方必须 fail closed。 */
export function normalizeRuntimeProfile(health: unknown): RuntimeProfile {
  const issues = new Set<RuntimeProfileIssue>();
  const source = isRecord(health) ? health : {};
  if (!isRecord(health)) issues.add('invalid-status');
  else if (health.status !== 'ok') issues.add('invalid-status');

  const rawPlatform = source.platform;
  const platform: RuntimePlatform | null =
    rawPlatform === 'win32' || rawPlatform === 'linux' || rawPlatform === 'darwin'
      ? rawPlatform : null;
  if (platform === null) issues.add('invalid-platform');

  const screen = isRecord(source.screen)
    && Number.isFinite(source.screen.width) && Number.isFinite(source.screen.height)
    && (source.screen.width as number) > 0 && (source.screen.height as number) > 0
    ? { width: source.screen.width as number, height: source.screen.height as number }
    : null;
  if (screen === null) {
    if (isRecord(source.screen) && typeof source.screen.error === 'string') issues.add('screen-unavailable');
    else issues.add('invalid-screen');
  }

  const capabilities: Capability[] = [];
  if (!Array.isArray(source.capabilities)) {
    issues.add('invalid-capabilities');
  } else {
    for (const entry of source.capabilities) {
      if (typeof entry !== 'string' || !KNOWN_CAPABILITIES.has(entry)) {
        issues.add('unknown-capability');
      } else {
        capabilities.push(entry as Capability);
      }
    }
  }
  capabilities.sort((a, b) => ALL_CAPS.indexOf(a) - ALL_CAPS.indexOf(b));
  const uniqueCapabilities = capabilities.filter((entry, index) => index === 0 || entry !== capabilities[index - 1]);

  const features: Partial<Record<PhysicalExecutionFeature, true>> = {};
  if (source.execution_features !== undefined && !isRecord(source.execution_features)) {
    issues.add('invalid-features');
  } else if (isRecord(source.execution_features)) {
    for (const [key, value] of Object.entries(source.execution_features)) {
      if (!KNOWN_FEATURE_SET.has(key)) {
        issues.add('unknown-feature');
      } else if (typeof value !== 'boolean') {
        issues.add('invalid-feature-value');
      } else if (value === true) {
        features[key as PhysicalExecutionFeature] = true;
      }
    }
  }

  const switchWindowMethod = source.switch_window_method === 'native'
    || source.switch_window_method === 'hotkey_only' || source.switch_window_method === 'unavailable'
    ? source.switch_window_method : 'unavailable';
  if (switchWindowMethod === 'unavailable' && source.switch_window_method !== 'unavailable') {
    issues.add('invalid-switch-window-method');
  }

  const screenshotTransport = source.screenshot_transport === 'shm'
    || source.screenshot_transport === 'mmap-file' || source.screenshot_transport === 'base64'
    ? source.screenshot_transport : 'base64';
  if (screenshotTransport === 'base64' && source.screenshot_transport !== 'base64') {
    issues.add('invalid-screenshot-transport');
  }

  const funnel = isRecord(source.ui_funnel) ? source.ui_funnel : {};
  if (!isRecord(source.ui_funnel)) issues.add('invalid-ui-funnel');
  const l1Tree = funnel.l1_tree === 'available';
  const l2Ocr = funnel.l2_ocr === 'available';
  if (funnel.l1_tree !== undefined && funnel.l1_tree !== 'available' && funnel.l1_tree !== 'unavailable') {
    issues.add('invalid-ui-funnel');
  }
  if (funnel.l2_ocr !== undefined && funnel.l2_ocr !== 'available' && funnel.l2_ocr !== 'unavailable') {
    issues.add('invalid-ui-funnel');
  }
  const l3Vlm = cleanLabel(funnel.l3_vlm) ?? 'unknown';
  if (funnel.l3_vlm !== undefined && l3Vlm === 'unknown') issues.add('invalid-ui-funnel');
  const l3Arbitration = funnel.l3_arbitration_enabled === true;
  if (funnel.l3_arbitration_enabled !== undefined && typeof funnel.l3_arbitration_enabled !== 'boolean') {
    issues.add('invalid-ui-funnel');
  }

  return finishProfile({
    platform,
    windowFamily: platform === null ? null : windowFamilyOf(platform),
    screen,
    capabilities: uniqueCapabilities,
    features,
    switchWindowMethod,
    screenshotTransport,
    uiFunnel: { l1Tree, l2Ocr, l3Vlm, l3Arbitration },
    surfaces: normalizeSurfaces(source, issues),
    pixelDomain: normalizePixelDomain(source.pixel_domain, issues),
    auth: normalizeAuth(source.auth, issues),
    valid: false,
    issues: [],
  }, issues);
}

const ISSUE_ORDER: readonly RuntimeProfileIssue[] = [
  'invalid-status', 'invalid-platform', 'invalid-capabilities', 'unknown-capability',
  'invalid-features', 'unknown-feature', 'invalid-feature-value',
  'invalid-screen', 'screen-unavailable', 'invalid-switch-window-method',
  'invalid-screenshot-transport', 'invalid-ui-funnel', 'invalid-surfaces',
  'invalid-surface-entry', 'surface-list-truncated', 'invalid-controllers',
  'invalid-pixel-domain', 'invalid-auth',
];

const CRITICAL_ISSUES = new Set<RuntimeProfileIssue>([
  'invalid-status', 'invalid-platform', 'invalid-capabilities', 'invalid-features',
  'invalid-switch-window-method', 'invalid-screenshot-transport',
  'invalid-ui-funnel', 'invalid-surfaces', 'invalid-surface-entry',
  'surface-list-truncated', 'invalid-controllers', 'invalid-auth',
]);

function finishProfile(
  profile: RuntimeProfile,
  issues: Set<RuntimeProfileIssue>,
): RuntimeProfile {
  const ordered = ISSUE_ORDER.filter(issue => issues.has(issue));
  return {
    ...profile,
    valid: !ordered.some(issue => CRITICAL_ISSUES.has(issue)),
    issues: ordered.slice(0, RUNTIME_PROFILE_MAX_ISSUES),
  };
}

function normalizeSurfaces(
  source: Record<string, unknown>,
  issues: Set<RuntimeProfileIssue>,
): RuntimeProfile['surfaces'] {
  const controllers = source.controllers;
  let androidController: RuntimeProfile['surfaces']['androidController'] = 'unknown';
  if (controllers !== undefined) {
    if (!Array.isArray(controllers) || controllers.some(entry => typeof entry !== 'string')) {
      issues.add('invalid-controllers');
    } else {
      androidController = controllers.includes('android') ? 'present' : 'absent';
    }
  }

  const raw = source.surfaces;
  if (raw === undefined) {
    return { host: [], android: [], androidProbed: false, inventoryKnown: false, androidController };
  }
  if (!isRecord(raw)) {
    issues.add('invalid-surfaces');
    return { host: [], android: [], androidProbed: false, inventoryKnown: false, androidController };
  }

  const inventoryKnown = Array.isArray(raw.host) && Array.isArray(raw.android);
  if (!inventoryKnown) issues.add('invalid-surfaces');
  if (raw.android_probed !== undefined && typeof raw.android_probed !== 'boolean') {
    issues.add('invalid-surfaces');
  }
  const host = new Set<number>();
  const android = new Set<string>();
  let truncated = false;

  if (Array.isArray(raw.host)) {
    for (const entry of raw.host) {
      if (host.size >= RUNTIME_PROFILE_MAX_SURFACES) { truncated = true; break; }
      const spec = parseSurfaceEntry(entry);
      if (spec === null || spec.kind !== 'host') issues.add('invalid-surface-entry');
      else host.add(spec.index);
    }
  }
  if (Array.isArray(raw.android)) {
    for (const entry of raw.android) {
      if (android.size >= RUNTIME_PROFILE_MAX_SURFACES) { truncated = true; break; }
      const spec = parseSurfaceEntry(entry);
      if (spec === null || spec.kind !== 'android') issues.add('invalid-surface-entry');
      else android.add(spec.serial);
    }
  }
  if (truncated) issues.add('surface-list-truncated');
  if (androidController === 'unknown' && android.size > 0) androidController = 'present';
  if (androidController === 'absent' && android.size > 0) issues.add('invalid-surfaces');

  return {
    host: [...host].sort((a, b) => a - b),
    android: [...android].sort(),
    androidProbed: raw.android_probed === true,
    inventoryKnown,
    androidController,
  };
}

function parseSurfaceEntry(value: unknown): SurfaceSpec | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 256 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    return parseSurfaceId(trimmed);
  } catch {
    return null;
  }
}

function normalizePixelDomain(value: unknown, issues: Set<RuntimeProfileIssue>): RuntimePixelDomain {
  if (value === undefined) return 'unknown';
  if (!isRecord(value)) {
    issues.add('invalid-pixel-domain');
    return 'unknown';
  }
  if (value.pixel_domain === 'physical' || value.pixel_domain === 'logical') return value.pixel_domain;
  if (value.pixel_domain !== undefined && value.pixel_domain !== 'unknown') {
    issues.add('invalid-pixel-domain');
  }
  return 'unknown';
}

function normalizeAuth(value: unknown, issues: Set<RuntimeProfileIssue>): RuntimeProfile['auth'] {
  if (!isRecord(value)) {
    issues.add('invalid-auth');
    return { pidAttestation: false, capabilityToken: false, attestationMode: null };
  }
  const mode = cleanLabel(value.attestation_mode);
  if (value.attestation_mode !== undefined && mode === null) issues.add('invalid-auth');
  return {
    pidAttestation: value.pid_attestation === true,
    capabilityToken: value.capability_token === true,
    attestationMode: mode,
  };
}

type SurfaceDecision =
  | { ok: true; spec?: SurfaceSpec; surface?: string }
  | { ok: false; issue: RuntimeRouteIssue };

function evaluateSurface(
  profile: RuntimeProfile,
  value: unknown,
  feature: PhysicalExecutionFeature = 'surface_routing',
): SurfaceDecision {
  if (value === undefined) return { ok: true };
  if (profile.features[feature] !== true) return { ok: false, issue: 'surface-feature-unavailable' };
  const spec = parseSurfaceEntry(value);
  if (spec === null) return { ok: false, issue: 'invalid-surface' };
  if (spec.kind === 'host') {
    if (profile.surfaces.inventoryKnown && profile.surfaces.host.length > 0
      && !profile.surfaces.host.includes(spec.index)) {
      return { ok: false, issue: 'surface-not-declared' };
    }
    return { ok: true, spec, surface: `host:${spec.index}` };
  }
  if (profile.surfaces.androidController === 'absent') {
    return { ok: false, issue: 'android-unavailable' };
  }
  if (profile.surfaces.inventoryKnown && profile.surfaces.androidProbed
    && !profile.surfaces.android.includes(spec.serial)) {
    return { ok: false, issue: 'surface-not-declared' };
  }
  return { ok: true, spec, surface: `android:${spec.serial}` };
}

function evaluateExpectedWindow(
  profile: RuntimeProfile,
  value: unknown,
  surface?: SurfaceSpec,
): RuntimeEndpointDecision {
  if (value === undefined) return { ok: true };
  if (profile.features.expected_window_identity !== true) {
    return { ok: false, issue: 'expected-window-feature-unavailable' };
  }
  if (profile.platform !== 'win32' || surface?.kind === 'android') {
    return { ok: false, issue: 'expected-window-unsupported' };
  }
  if (!isCanonicalNativeWindowId(value) || !value.startsWith('win32:')) {
    return { ok: false, issue: 'invalid-window-id' };
  }
  return { ok: true, windowId: value };
}

function evaluateModifiers(profile: RuntimeProfile, value: unknown, surface?: SurfaceSpec): RuntimeEndpointDecision {
  if (value === undefined || (Array.isArray(value) && value.length === 0)) return { ok: true };
  if (surface?.kind === 'android') return { ok: false, issue: 'android-modifiers-unsupported' };
  if (profile.features.pointer_modifiers !== true) return { ok: false, issue: 'feature-unavailable' };
  return { ok: true };
}

function evaluateGeometry(profile: RuntimeProfile, value: unknown, surface?: SurfaceSpec): RuntimeEndpointDecision {
  if (value === undefined || value === null) return { ok: true };
  if (surface?.kind === 'android') return { ok: false, issue: 'android-geometry-unsupported' };
  if (profile.features.expected_geometry !== true) return { ok: false, issue: 'feature-unavailable' };
  return { ok: true };
}

function evaluatePointerVerb(
  profile: RuntimeProfile,
  verb: string,
  body: Record<string, unknown>,
): RuntimeEndpointDecision {
  const surfaceDecision = evaluateSurface(profile, body.surface);
  if (!surfaceDecision.ok) return surfaceDecision;
  const modifiers = evaluateModifiers(profile, body.modifiers, surfaceDecision.spec);
  if (!modifiers.ok) return modifiers;
  if (body.expected_click_frame !== undefined) {
    if (profile.features.click_frame_check !== true) return { ok: false, issue: 'feature-unavailable' };
    if (verb !== 'click_mouse' || body.surface !== undefined || !isRecord(body.expected_geometry)
      || typeof body.expected_click_frame !== 'string' || !/^[a-f0-9]{32}$/.test(body.expected_click_frame)) {
      return { ok: false, issue: 'invalid-profile' };
    }
  }
  const geometry = evaluateGeometry(profile, body.expected_geometry, surfaceDecision.spec);
  if (!geometry.ok) return geometry;
  const expectedWindow = evaluateExpectedWindow(
    profile, body.expected_window_id, surfaceDecision.spec,
  );
  if (!expectedWindow.ok) return expectedWindow;
  return {
    ok: true,
    ...(surfaceDecision.surface !== undefined ? { surface: surfaceDecision.surface } : {}),
    ...(expectedWindow.ok && expectedWindow.windowId !== undefined
      ? { windowId: expectedWindow.windowId } : {}),
  };
}

const PROFILED_ENDPOINTS = new Set<string>([
  '/click_mouse', '/type_text', '/type_field', '/scroll_page', '/press_hotkey', '/drag_mouse',
  '/move_mouse', '/take_screenshot', '/get_ui_tree', '/switch_window',
  '/switch_window_by_id', '/action',
]);

export function isRuntimeProfiledEndpoint(path: string): boolean {
  return PROFILED_ENDPOINTS.has(path);
}

/** 纯派发裁决：未知端点保持旧行为；已知端点在 opt-in 消费侧 fail closed。 */
export function evaluateRuntimeEndpoint(
  profile: RuntimeProfile,
  path: string,
  body: unknown,
): RuntimeEndpointDecision {
  if (!PROFILED_ENDPOINTS.has(path)) return { ok: true };
  if (!profile.valid) return { ok: false, issue: 'invalid-profile' };
  const args = isRecord(body) ? body : {};

  if (path === '/action') {
    if (typeof args.verb !== 'string' || !ATOMIC_VERBS.has(args.verb)) {
      return { ok: false, issue: 'invalid-atomic-verb' };
    }
    if (!isRecord(args.params)) return { ok: false, issue: 'invalid-profile' };
    if (profile.features.atomic_deadline !== true) return { ok: false, issue: 'feature-unavailable' };
    if (args.params.dry_run === true && profile.features.atomic_dry_run !== true) {
      return { ok: false, issue: 'feature-unavailable' };
    }
    const merged: Record<string, unknown> = { ...args.params };
    if (args.expected_geometry !== undefined) merged.expected_geometry = args.expected_geometry;
    if (args.expected_window_id !== undefined) merged.expected_window_id = args.expected_window_id;
    if (args.expected_effective_keys !== undefined) merged.expected_effective_keys = args.expected_effective_keys;
    return evaluateRuntimeEndpoint(profile, `/${args.verb}`, merged);
  }

  if (path === '/take_screenshot') {
    const surface = evaluateSurface(profile, args.surface);
    if (!surface.ok) return surface;
    if (args.display !== undefined) {
      if (profile.features.display_selection !== true) return { ok: false, issue: 'feature-unavailable' };
      if (!Number.isInteger(args.display) || (args.display as number) < 0) {
        return { ok: false, issue: 'invalid-surface' };
      }
    }
    return surface.ok ? { ok: true, ...(surface.surface ? { surface: surface.surface } : {}) } : surface;
  }

  if (path === '/get_ui_tree') {
    const source = args.source ?? 'auto';
    if (source !== 'auto' && source !== 'tree' && source !== 'ocr' && source !== 'vlm') {
      return { ok: false, issue: 'ui-tree-source-unsupported' };
    }
    if (source !== 'auto' && profile.features.ui_tree_source !== true) {
      return { ok: false, issue: 'feature-unavailable' };
    }
    const surface = evaluateSurface(profile, args.surface, 'ui_tree_surface');
    if (!surface.ok) return surface;
    if (surface.spec !== undefined
      && (surface.spec.kind !== 'host' || profile.platform !== 'win32' || source !== 'tree')) {
      return { ok: false, issue: 'ui-tree-surface-unsupported' };
    }
    if (args.window_id !== undefined) {
      if (source !== 'tree' || profile.platform !== 'win32'
        || !isCanonicalNativeWindowId(args.window_id) || !args.window_id.startsWith('win32:')) {
        return { ok: false, issue: 'ui-tree-window-unsupported' };
      }
      return { ok: true, windowId: args.window_id };
    }
    return { ok: true, ...(surface.surface ? { surface: surface.surface } : {}) };
  }

  if (path === '/switch_window_by_id') {
    if (!isCanonicalNativeWindowId(args.window_id)) return { ok: false, issue: 'invalid-window-id' };
    if (profile.windowFamily === null || !args.window_id.startsWith(`${profile.windowFamily}:`)) {
      return { ok: false, issue: 'window-family-mismatch' };
    }
    if (profile.switchWindowMethod !== 'native') return { ok: false, issue: 'window-switch-unavailable' };
    return { ok: true, windowId: args.window_id };
  }

  if (path === '/switch_window') {
    if (profile.switchWindowMethod === 'unavailable') {
      return { ok: false, issue: 'window-switch-unavailable' };
    }
    if (typeof args.keyword === 'string' && args.keyword.trim() !== ''
      && profile.switchWindowMethod !== 'native') {
      return { ok: false, issue: 'window-switch-unavailable' };
    }
    return { ok: true };
  }

  if (path === '/click_mouse' || path === '/drag_mouse') {
    return evaluatePointerVerb(profile, path.slice(1), args);
  }

  if (path === '/move_mouse') {
    const surface = evaluateSurface(profile, args.surface);
    if (!surface.ok) return surface;
    if (surface.spec?.kind === 'android') return { ok: false, issue: 'android-hover-unsupported' };
    return { ok: true, ...(surface.surface ? { surface: surface.surface } : {}) };
  }

  if (path === '/type_text' || path === '/type_field') {
    if (path === '/type_field' && (profile.features.guarded_edit !== true ||
        (args.expected_anchor !== undefined && profile.features.guarded_edit_anchor !== true) ||
        !args.expected_window_id || args.verify_value !== true || args.clear_first !== false ||
        (args.surface !== undefined && args.surface !== 'host:0') ||
        typeof args.expected_field !== 'string' || !/^[0-9a-f]{64}$/.test(args.expected_field))) {
      return { ok: false, issue: 'feature-unavailable' };
    }
    const surface = evaluateSurface(profile, args.surface);
    if (!surface.ok) return surface;
    const expectedWindow = evaluateExpectedWindow(profile, args.expected_window_id, surface.spec);
    if (!expectedWindow.ok) return expectedWindow;
    if (args.verify_value === true) {
      if (surface.spec?.kind === 'android') {
        return { ok: false, issue: 'android-value-verification-unsupported' };
      }
      if (profile.features.uia_value_verification !== true) {
        return { ok: false, issue: 'feature-unavailable' };
      }
    }
    return {
      ok: true,
      ...(surface.surface ? { surface: surface.surface } : {}),
      ...(expectedWindow.ok && expectedWindow.windowId ? { windowId: expectedWindow.windowId } : {}),
    };
  }

  if (path === '/press_hotkey') {
    const surface = evaluateSurface(profile, args.surface);
    if (!surface.ok) return surface;
    const expectedWindow = evaluateExpectedWindow(profile, args.expected_window_id, surface.spec);
    if (!expectedWindow.ok) return expectedWindow;
    if (args.expected_effective_keys !== undefined
      && profile.features.effective_hotkey_snapshot !== true) {
      return { ok: false, issue: 'feature-unavailable' };
    }
    return {
      ok: true,
      ...(surface.surface ? { surface: surface.surface } : {}),
      ...(expectedWindow.ok && expectedWindow.windowId ? { windowId: expectedWindow.windowId } : {}),
    };
  }

  if (path === '/scroll_page') return evaluateSurface(profile, args.surface);
  return { ok: true };
}

/** 有界、确定性的画像状态机；快照永不泄露内部可变对象。 */
export class RuntimeProfileMachine {
  private profile: RuntimeProfile | null = null;
  private revision = 0;

  update(health: unknown): RuntimeProfile {
    this.profile = normalizeRuntimeProfile(health);
    this.revision += 1;
    return cloneProfile(this.profile);
  }

  snapshot(): RuntimeProfile | null {
    return this.profile === null ? null : cloneProfile(this.profile);
  }

  reset(): void {
    this.profile = null;
    this.revision += 1;
  }

  getRevision(): number {
    return this.revision;
  }
}
