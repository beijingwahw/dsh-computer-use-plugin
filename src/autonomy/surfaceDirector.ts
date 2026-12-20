// Frontier Runtime Surface Director：自主环的确定性 surface 固定与同源校验纯核。
// 不发请求、不读宿主平台、不持有密钥；profile 由宿主注入，选择只依赖显式 health 事实。
import { isCanonicalNativeWindowId } from '../physicalExecution/contracts.js';
import type { RuntimeProfile } from '../physicalExecution/runtimeProfile.js';
import { parseSurfaceId, type SurfaceSpec } from '../physicalBackend.surface.js';

export type SurfaceDirectorIssue =
  | 'profile-unavailable'
  | 'invalid-profile'
  | 'surface-routing-unavailable'
  | 'invalid-surface'
  | 'surface-not-declared'
  | 'android-unavailable'
  | 'android-inventory-unknown'
  | 'surface-selection-required'
  | 'surface-mismatch'
  | 'invalid-window-id'
  | 'window-family-mismatch'
  | 'window-surface-conflict';

export type SurfaceSelectionReason = 'configured' | 'pinned' | 'window-hint' | 'host-primary' | 'single-host';

export interface SurfaceSelectionRequest {
  /** 动作载荷中的 surface；只能与固定 surface 一致，不能触发中途切换。 */
  requestedSurface?: unknown;
  /** 原生窗口身份；不是 display/surface 身份。 */
  windowId?: unknown;
  /** 宿主可信的当前窗口 surface 提示；只接受已声明 host surface。 */
  surfaceHint?: unknown;
}

export interface SurfaceSelectionOptions extends SurfaceSelectionRequest {
  /** 宿主可信配置；空串表示自动选择 host。 */
  configuredSurface?: unknown;
  /** 已固定 surface；存在时只允许重新验证，不允许切换。 */
  currentSurface?: string | null;
}

export type SurfaceSelection =
  | { ok: true; surface: string; spec: SurfaceSpec; reason: SurfaceSelectionReason }
  | { ok: false; issue: SurfaceDirectorIssue; message: string };

export type SurfaceDecision =
  | { ok: true; surface: string; reason: SurfaceSelectionReason; profile: RuntimeProfile }
  | { ok: false; issue: SurfaceDirectorIssue; message: string };

export type RuntimeProfileSource = () => RuntimeProfile | null | Promise<RuntimeProfile | null>;

export interface SurfaceDirectorPort {
  resolve(request?: SurfaceSelectionRequest): Promise<SurfaceDecision> | SurfaceDecision;
  current(): string | null;
  snapshot(): RuntimeProfile | null;
  reset(): void;
}

export interface RuntimeSurfaceDirectorOptions {
  profileSource: RuntimeProfileSource;
  configuredSurface?: string;
}

function fail(issue: SurfaceDirectorIssue, message: string): SurfaceSelection {
  return { ok: false, issue, message };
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
    pixelDomain: profile.pixelDomain,
    auth: { ...profile.auth },
    issues: [...profile.issues],
  };
}

function parseExplicitSurface(value: unknown): SurfaceSpec | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > 256 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    return parseSurfaceId(trimmed);
  } catch {
    return null;
  }
}

function canonicalSurface(spec: SurfaceSpec): string {
  return spec.kind === 'host' ? `host:${spec.index}` : `android:${spec.serial}`;
}

function validateSurface(profile: RuntimeProfile, spec: SurfaceSpec): SurfaceSelection | null {
  if (!profile.surfaces.inventoryKnown) {
    return fail('surface-not-declared', 'surface inventory is unknown');
  }
  if (spec.kind === 'host') {
    if (!profile.surfaces.host.includes(spec.index)) {
      return fail('surface-not-declared', 'host surface is not declared by runtime health');
    }
    return null;
  }
  if (profile.surfaces.androidController !== 'present') {
    return fail('android-unavailable', 'android controller is not declared present');
  }
  if (!profile.surfaces.androidProbed) {
    return fail('android-inventory-unknown', 'android inventory has not been probed');
  }
  if (!profile.surfaces.android.includes(spec.serial)) {
    return fail('surface-not-declared', 'android surface is not declared by runtime health');
  }
  return null;
}

function normalizeWindowId(value: unknown): string | null | SurfaceSelection {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    return fail('invalid-window-id', 'target window identity is not canonical');
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (!isCanonicalNativeWindowId(trimmed)) {
    return fail('invalid-window-id', 'target window identity is not canonical');
  }
  return trimmed;
}

/** 纯选择：配置显式 surface > 已固定 surface > host:0 > 单 host；Android 永不自动选择。 */
export function selectRuntimeSurface(
  profile: RuntimeProfile | null,
  options: SurfaceSelectionOptions = {},
): SurfaceSelection {
  if (profile === null) return fail('profile-unavailable', 'runtime profile is unavailable');
  if (!profile.valid) return fail('invalid-profile', 'runtime profile is invalid');
  if (profile.features.surface_routing !== true) {
    return fail('surface-routing-unavailable', 'runtime health does not declare surface routing');
  }

  const windowId = normalizeWindowId(options.windowId);
  if (windowId !== null && typeof windowId !== 'string') return windowId;

  let selected: { spec: SurfaceSpec; reason: SurfaceSelectionReason } | null = null;
  if (options.currentSurface !== undefined && options.currentSurface !== null) {
    const spec = parseExplicitSurface(options.currentSurface);
    if (spec === null) return fail('invalid-surface', 'pinned surface is invalid');
    selected = { spec, reason: 'pinned' };
  } else if (options.configuredSurface !== undefined && options.configuredSurface !== '') {
    const spec = parseExplicitSurface(options.configuredSurface);
    if (spec === null) return fail('invalid-surface', 'configured surface is invalid');
    selected = { spec, reason: 'configured' };
  } else if (options.surfaceHint !== undefined && options.surfaceHint !== null && options.surfaceHint !== '') {
    const spec = parseExplicitSurface(options.surfaceHint);
    if (spec === null) return fail('invalid-surface', 'window surface hint is invalid');
    if (spec.kind !== 'host') {
      return fail('window-surface-conflict', 'native window surface hint cannot target Android');
    }
    selected = { spec, reason: 'window-hint' };
  } else if (profile.surfaces.host.includes(0)) {
    selected = { spec: { kind: 'host', index: 0 }, reason: 'host-primary' };
  } else if (profile.surfaces.host.length === 1) {
    selected = { spec: { kind: 'host', index: profile.surfaces.host[0] }, reason: 'single-host' };
  } else {
    return fail('surface-selection-required', 'an explicit host or android surface is required');
  }

  const surfaceError = validateSurface(profile, selected.spec);
  if (surfaceError !== null) return surfaceError;
  const surface = canonicalSurface(selected.spec);

  if (options.requestedSurface !== undefined && options.requestedSurface !== '') {
    const requested = parseExplicitSurface(options.requestedSurface);
    if (requested === null) return fail('invalid-surface', 'requested surface is invalid');
    if (canonicalSurface(requested) !== surface) {
      return fail('surface-mismatch', 'requested surface differs from the fixed autonomy surface');
    }
  }

  if (windowId !== null) {
    if (selected.spec.kind === 'android') {
      return fail('window-surface-conflict', 'native window identity cannot target an android surface');
    }
    if (profile.windowFamily === null || !windowId.startsWith(`${profile.windowFamily}:`)) {
      return fail('window-family-mismatch', 'target window family differs from runtime health');
    }
    if ((options.currentSurface === undefined || options.currentSurface === null) &&
        (options.configuredSurface === undefined || options.configuredSurface === '') &&
        (options.surfaceHint === undefined || options.surfaceHint === null || options.surfaceHint === '') &&
        profile.surfaces.host.length > 1) {
      return fail('surface-selection-required', 'window identity does not identify a host surface');
    }
  }

  return { ok: true, surface, spec: selected.spec, reason: selected.reason };
}

/** 有界、懒读取、表面固定的 director。构造期零探活；后续 resolve 重验固定表面。 */
export class RuntimeSurfaceDirector implements SurfaceDirectorPort {
  private readonly profileSource: RuntimeProfileSource;
  private readonly configuredSurface: string;
  private selectedSurface: string | null = null;
  private profile: RuntimeProfile | null = null;

  constructor(options: RuntimeSurfaceDirectorOptions) {
    this.profileSource = options.profileSource;
    this.configuredSurface = (options.configuredSurface ?? '').trim();
  }

  async resolve(request: SurfaceSelectionRequest = {}): Promise<SurfaceDecision> {
    let next: RuntimeProfile | null;
    try {
      next = await this.profileSource();
    } catch {
      return { ok: false, issue: 'profile-unavailable', message: 'runtime profile source failed' };
    }
    if (next === null) {
      return { ok: false, issue: 'profile-unavailable', message: 'runtime profile is unavailable' };
    }
    const selection = selectRuntimeSurface(next, {
      ...request,
      configuredSurface: this.configuredSurface,
      currentSurface: this.selectedSurface,
    });
    if (!selection.ok) return selection;
    this.selectedSurface = selection.surface;
    this.profile = cloneProfile(next);
    return {
      ok: true,
      surface: selection.surface,
      reason: selection.reason,
      profile: cloneProfile(this.profile),
    };
  }

  current(): string | null {
    return this.selectedSurface;
  }

  snapshot(): RuntimeProfile | null {
    return this.profile === null ? null : cloneProfile(this.profile);
  }

  reset(): void {
    this.selectedSurface = null;
    this.profile = null;
  }
}
