import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system';
import * as backend from '../physicalBackend';
import { normalizeHash, hammingDistance } from '../perceptualHash';
import { toolOk, toolErr } from '../toolResult';
import { parseSurfaceId } from '../physicalBackend.surface';
import {
  observeTabSwitch,
  TAB_IDENTITY_SETTLE_MS,
  type ActiveTabSnapshot,
} from '../physicalExecution/tabIdentity';

export const TAB_SWITCH_STABLE_DISTANCE = 3;

export function judgeTabSwitch(
  hashBefore: string | null | undefined,
  hashAfter: string | null | undefined,
  stableDistance: number = TAB_SWITCH_STABLE_DISTANCE,
): boolean | null {
  if (!hashBefore || !hashAfter) return null;
  try {
    return hammingDistance(normalizeHash(hashBefore), normalizeHash(hashAfter)) > stableDistance;
  } catch {
    return null;
  }
}

let tabHashCaptureOverride: ((surface?: string) => Promise<string | null>) | null = null;

export function _setTabHashCaptureForTest(fn: ((surface?: string) => Promise<string | null>) | null): void {
  tabHashCaptureOverride = fn;
}

async function captureTabHash(surface?: string): Promise<string | null> {
  if (tabHashCaptureOverride) {
    try {
      return await tabHashCaptureOverride(surface);
    } catch {
      return null;
    }
  }
  if (backend.healthSnapshot() === null) return null;
  try {
    const cap = await backend.captureProcessed({
      metaOnly: true, wantHashes: true, ...(surface !== undefined ? { surface } : {}),
    });
    return cap?.dhash ?? null;
  } catch {
    return null;
  }
}

function activeTabLabel(snapshot: ActiveTabSnapshot): string {
  return snapshot.status === 'observed'
    ? snapshot.tabs[snapshot.activeIndex!] ?? '?'
    : snapshot.status;
}

export const switchTabTool = defineTool({
  name: 'switch_tab',
  description: 'Switches to the next or previous browser tab. Useful for multitasking within the browser.',
  parameters: {
    direction: {
      type: 'string',
      required: true,
      description: 'Direction to switch tabs. Options: "next", "previous".',
    },
    surface: {
      type: 'string',
      description: 'Explicit target surface: "host:<index>" or "android:<serial>". Omit for the legacy host focus.',
    },
  },
  output: {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: value }],
  },
  async execute(args) {
    const { direction } = args;
    if (direction !== 'next' && direction !== 'previous') {
      return toolErr('Tab switch validation failed.', 'Invalid direction.',
        'Retry with direction "next" or "previous".');
    }

    let surface: string | undefined;
    if (args.surface !== undefined) {
      if (typeof args.surface !== 'string') {
        return toolErr('Tab switch validation failed.', 'Invalid surface: expected a string.',
          'Use host:<index> or android:<serial>.');
      }
      try {
        parseSurfaceId(args.surface);
        surface = args.surface.trim();
      } catch (error: any) {
        return toolErr('Tab switch validation failed.', error.message,
          'Use host:<index> or android:<serial>.');
      }
    }

    try {
      const shortcut = direction === 'next' ? 'ctrl+tab' : 'ctrl+shift+tab';
      const hashBefore = await captureTabHash(surface);
      const observed = await observeTabSwitch(
        () => backend.captureTabIdentityElements(surface),
        () => system.pressHotkey(direction === 'next' ? ['ctrl', 'tab'] : ['ctrl', 'shift', 'tab'], surface),
        TAB_IDENTITY_SETTLE_MS,
      );
      const { identity } = observed;
      const before = activeTabLabel(identity.before);
      const after = identity.after ? activeTabLabel(identity.after) : 'not-observed';
      const screenChanged = identity.after && hashBefore !== null
        ? judgeTabSwitch(hashBefore, await captureTabHash(surface))
        : null;
      const activeTabChanged = identity.outcome === 'changed' ? true
        : identity.outcome === 'unchanged' ? false : null;
      const beforeIndex = identity.before.activeIndex;
      const afterIndex = identity.after?.activeIndex ?? null;
      const evidence = {
        active_tab_changed: activeTabChanged,
        active_tab_before: before,
        active_tab_after: after,
        active_tab_index_before: beforeIndex,
        active_tab_index_after: afterIndex,
        tab_count_before: identity.before.tabs.length,
        tab_count_after: identity.after?.tabs.length ?? null,
        outcome: identity.outcome,
        screen_changed: screenChanged,
      };
      const anchor = {
        direction, shortcut,
        ...(surface !== undefined ? { surface } : {}),
        tab_switch_evidence: evidence,
      };

      if (identity.outcome === 'changed') {
        return toolOk(
          `Switched to the ${direction} tab.`,
          anchor,
          `CLOSED-LOOP: active tab identity changed from index ${beforeIndex} ("${before}") ` +
            `to index ${afterIndex} ("${after}"). ` +
            "Call 'take_screenshot' to verify the visible content matches your expectation.",
        );
      }
      if (identity.outcome === 'unchanged') {
        return toolErr(
          `Tab switch (${direction}) failed.`,
          `[TAB_IDENTITY_CONFLICT] shortcut delivered but active tab stayed "${before}"`,
          "Call 'take_screenshot' to inspect the actual active tab before further input; " +
            'do not repeat the shortcut blindly or assume the requested tab is active.',
          anchor,
        );
      }
      return toolErr(
        `Tab switch (${direction}) failed.`,
        `[TAB_IDENTITY_${identity.outcome.toUpperCase()}] API may have executed; before=${before}; after=${after}`,
        "Call 'take_screenshot' to identify the actual active tab before further input; " +
          'do not repeat the shortcut blindly because the first delivery may already have switched tabs.',
        anchor,
      );
    } catch (error: any) {
      return toolErr(`Tab switch (${direction}) failed.`, error.message,
        "The browser may not be focused. Click inside the browser area first, or retry after 'take_screenshot'.");
    }
  },
});
