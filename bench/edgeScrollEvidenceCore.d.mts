export interface ScrollDispatch {
  at: number;
  direction: string;
  amount: number;
  foreground?: { windowId?: string | null } | null;
  error?: string | null;
}

export interface ScrollClickDispatch {
  at: number;
  normalized?: { x: number; y: number } | null;
  foreground?: { windowId?: string | null } | null;
  error?: string | null;
}

export interface ScrollWindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScrollWorldState {
  ready?: boolean;
  initialButtonVisible?: boolean;
  scrollY?: number;
  maxScrollY?: number;
  scrollCount?: number;
  buttonVisible?: boolean;
  applied?: boolean;
  done?: boolean;
  applyCount?: number;
  applyScrollY?: number;
  applyButtonVisible?: boolean;
  events?: readonly string[];
}

export interface ScrollVlmRequest {
  at: number;
  windowId: string;
  image: { width: number; height: number; sha256?: string };
}

export interface ScrollCleanup {
  remaining: readonly unknown[];
}

export interface ScrollActionInput {
  scrollDispatches?: readonly ScrollDispatch[] | null;
  clickDispatches?: readonly ScrollClickDispatch[] | null;
  typeDispatches?: readonly unknown[] | null;
  hotkeyDispatches?: readonly unknown[] | null;
  targetWindowId?: string | null;
  windowRect?: ScrollWindowRect | null;
}

export interface ScrollTimeline {
  scrollAt: number;
  clickAt: number;
  direction: 'down';
  amount: 1000;
}

export interface ScrollVlmScopeInput {
  requests?: readonly ScrollVlmRequest[] | null;
  targetWindowId?: string | null;
  frameSize?: { width: number; height: number } | null;
  scrollAt?: number | null;
}

export interface ScrollEvidenceInput extends ScrollActionInput {
  worldState?: ScrollWorldState | null;
  requests?: readonly ScrollVlmRequest[] | null;
  frameSize?: { width: number; height: number } | null;
  cleanup?: ScrollCleanup | null;
}

export function scrollActionTimeline(input?: ScrollActionInput | null): ScrollTimeline | null;
export function scrollWorldEvidenceMatches(state?: ScrollWorldState | null): boolean;
export function scrollVlmScopeMatches(input?: ScrollVlmScopeInput | null): boolean;
export function scrollCleanupMatches(cleanup?: ScrollCleanup | null): boolean;
export function scrollEvidenceMatches(input?: ScrollEvidenceInput | null): boolean;
