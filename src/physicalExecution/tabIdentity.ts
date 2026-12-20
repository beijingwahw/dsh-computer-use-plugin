import type { UIElement } from '../orchestration/contracts';

export const TAB_IDENTITY_SETTLE_MS = 300;

export interface TabIdentityElement {
  role: string;
  name: string;
  selected?: boolean | null;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface ActiveTabSnapshot {
  status: 'observed' | 'ambiguous' | 'unavailable';
  tabs: string[];
  activeIndex: number | null;
  signature: string;
}

export type TabIdentityOutcome = 'changed' | 'unchanged' | 'ambiguous' | 'unavailable';

/** Browsers may decorate inactive tab titles with a trailing separator; it is not tab identity. */
function tabSignatureName(name: string): string {
  return name.replace(/[\s\u00A0]+[-\u2013\u2014][\s\u00A0]*$/u, '').trim();
}

export interface TabIdentityVerdict {
  outcome: TabIdentityOutcome;
  before: ActiveTabSnapshot;
  after?: ActiveTabSnapshot;
}

function summarizeActiveTabs(
  elements: ReadonlyArray<TabIdentityElement | UIElement> | null | undefined,
): ActiveTabSnapshot {
  const items = (elements ?? []).filter(e => e.role === 'tabitem');
  const tabs = items.map(e => typeof e.name === 'string' ? e.name : '');
  const signature = JSON.stringify(items.map(e => [
    typeof e.name === 'string' ? tabSignatureName(e.name) : '',
    e.rect?.x ?? null, e.rect?.y ?? null, e.rect?.width ?? null, e.rect?.height ?? null,
  ]));
  const empty: ActiveTabSnapshot = { status: 'unavailable', tabs, activeIndex: null, signature };
  if (items.length === 0 || items.some(e => typeof e.selected !== 'boolean')) return empty;
  const selected = items.flatMap((e, index) => e.selected === true ? [index] : []);
  if (selected.length !== 1) return { ...empty, status: 'ambiguous' };
  return { status: 'observed', tabs, activeIndex: selected[0]!, signature };
}

function judgeTabIdentity(before: ActiveTabSnapshot, after: ActiveTabSnapshot): TabIdentityVerdict {
  if (before.status === 'unavailable' || after.status === 'unavailable') {
    return { outcome: 'unavailable', before, after };
  }
  if (before.status === 'ambiguous' || after.status === 'ambiguous' || before.signature !== after.signature) {
    return { outcome: 'ambiguous', before, after };
  }
  return {
    outcome: before.activeIndex === after.activeIndex ? 'unchanged' : 'changed',
    before,
    after,
  };
}

export async function observeTabSwitch<T>(
  capture: () => Promise<ReadonlyArray<TabIdentityElement | UIElement> | null | undefined>,
  deliver: () => Promise<T>,
  settleMs: number = TAB_IDENTITY_SETTLE_MS,
): Promise<{ identity: TabIdentityVerdict; delivery: T }> {
  let before: ActiveTabSnapshot;
  try {
    before = summarizeActiveTabs(await capture());
  } catch {
    before = summarizeActiveTabs(null);
  }
  const delivery = await deliver();
  if (before.status !== 'observed') {
    return { identity: { outcome: before.status, before }, delivery };
  }
  if (settleMs > 0) await new Promise(resolve => setTimeout(resolve, settleMs));
  let after: ActiveTabSnapshot;
  try {
    after = summarizeActiveTabs(await capture());
  } catch {
    after = summarizeActiveTabs(null);
  }
  return { identity: judgeTabIdentity(before, after), delivery };
}
