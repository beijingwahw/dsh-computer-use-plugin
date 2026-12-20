export interface NavigationHotkeyDispatch {
  at: number;
  keys: readonly string[];
  foreground?: { windowId?: string | null } | null;
}

export interface NavigationTypeDispatch {
  at: number;
  text: string;
  foreground?: { windowId?: string | null } | null;
}

export interface NavigationActionInput {
  hotkeyDispatches?: readonly NavigationHotkeyDispatch[] | null;
  typeDispatches?: readonly NavigationTypeDispatch[] | null;
  clickDispatches?: readonly unknown[] | null;
  scrollDispatches?: readonly unknown[] | null;
  targetWindowId?: string | null;
  twoUrl?: string | null;
  threeUrl?: string | null;
}

export interface NavigationTimeline {
  firstActionAt: number;
  lastActionAt: number;
  actions: Array<{ kind: 'hotkey'; keys: string[] } | { kind: 'type'; text: string }>;
}

export interface NavigationServerEvent {
  seq: number;
  event: 'pageshow';
  path: string;
  historyLength?: number;
  navigationType?: string;
  requestCounts?: Readonly<Record<string, number>>;
  at: number;
}

export interface NavigationServerState {
  ready?: boolean;
  events?: readonly NavigationServerEvent[];
  maxHistoryLength?: number;
  requestCounts?: Readonly<Record<string, number>>;
}

export interface NavigationPageObservation {
  targetId: string;
  path: string;
  visibility: string;
}

export interface NavigationObservation {
  activeTargetId: string;
  activePath: string;
  activeNavigationType?: string | null;
  targetCount: number;
  pages: readonly NavigationPageObservation[];
}

export interface NavigationVlmRequest {
  at: number;
  windowId: string;
  image: { width: number; height: number; sha256?: string };
}

export interface NavigationCleanup {
  remaining: readonly unknown[];
}

export interface NavigationEvidenceInput extends NavigationActionInput {
  serverState?: NavigationServerState | null;
  observations?: readonly NavigationObservation[] | null;
  initialTargetId?: string | null;
  requests?: readonly NavigationVlmRequest[] | null;
  frameSize?: { width: number; height: number } | null;
  cleanup?: NavigationCleanup | null;
}

export function navigationActionTimeline(input?: NavigationActionInput | null): NavigationTimeline | null;
export function navigationServerEvidenceMatches(state?: NavigationServerState | null): boolean;
export function navigationObservationMatches(observations?: readonly NavigationObservation[] | null, initialTargetId?: string | null): boolean;
export function navigationVlmScopeMatches(input?: {
  requests?: readonly NavigationVlmRequest[] | null;
  targetWindowId?: string | null;
  frameSize?: { width: number; height: number } | null;
  firstActionAt?: number | null;
  lastActionAt?: number | null;
} | null): boolean;
export function navigationCleanupMatches(cleanup?: NavigationCleanup | null): boolean;
export function navigationEvidenceMatches(input?: NavigationEvidenceInput | null): boolean | null;
