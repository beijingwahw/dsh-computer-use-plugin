// src/tools/switchWindow.ts
// 参数设计与模型实际拥有的信息粒度对齐：模型只能从截图读到部分标题 -> 关键词模糊匹配。
// B-4：返回值统一走 toolResult 工厂（反幻觉锚点全覆盖）。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system';
import { sleep } from '../actionVerifier';
import { readTextAny } from '../textReader';
import { ocrFuzzyIncludes } from '../fuzzy';
import { toolOk, toolErr } from '../toolResult';

// Y-5 焦点交接取证：切窗不是「调了 API」而是「目标窗口真的到了前台」。
// 证据阶梯 = 激活后独立前台标题 → OCR 标题条。切换回执里的 matched 只说明
// 选中了哪个窗口，不能证明 activate 后它仍是前台；不可读时显式标记未证实。

export interface ForegroundHandoffProof {
  verified: boolean;
  foreground_title: string | null;
  foreground_window_id?: string;
  evidence: 'native-title' | 'ocr-titlebar' | 'native-window-id' | 'unavailable';
}

export async function observeForegroundHandoffById(windowId: string, matchedTitle: string | null): Promise<ForegroundHandoffProof> {
  try {
    const identity = await system.getForegroundWindowIdentity();
    const observedId = typeof identity?.windowId === 'string' ? identity.windowId.trim() : '';
    if (observedId) {
      return {
        verified: observedId === windowId,
        foreground_title: identity?.title ?? null,
        foreground_window_id: observedId,
        evidence: 'native-window-id',
      };
    }
  } catch { /* 原生身份不可读：仅在有命中标题时降级 OCR */ }
  if (matchedTitle) return observeForegroundHandoff(matchedTitle);
  return { verified: false, foreground_title: null, evidence: 'unavailable' };
}

export async function observeForegroundHandoff(titleKeyword: string): Promise<ForegroundHandoffProof> {
  const needle = titleKeyword.toLowerCase().trim();
  let foreground: string | null = null;
  try {
    foreground = await system.getForegroundWindowTitle();
  } catch { /* 观察通道抖动：降级 OCR，绝不以 matched 自证 */ }

  if (foreground) {
    const hay = foreground.toLowerCase();
    return {
      verified: hay.includes(needle) || ocrFuzzyIncludes(needle, hay),
      foreground_title: foreground.replace(/\s+/g, ' ').trim().slice(0, 80),
      evidence: 'native-title',
    };
  }

  try {
    const strip = await readTextAny({ x: 0.0, y: 0.0, width: 1.0, height: 0.08 });
    const title = strip.text.replace(/[\s]+/g, ' ').trim().slice(0, 80);
    if (title) {
      const hay = title.toLowerCase();
      return {
        verified: hay.includes(needle) || ocrFuzzyIncludes(needle, hay),
        foreground_title: title,
        evidence: 'ocr-titlebar',
      };
    }
  } catch { /* OCR 缺席：保留未证实，不猜前台 */ }

  return { verified: false, foreground_title: null, evidence: 'unavailable' };
}

/**
 * Wait only as long as the foreground handoff needs.  A fixed 400 ms sleep
 * made every successful switch pay the full delay even when the native
 * identity was already updated.  The first observation is immediate, then a
 * short bounded backoff gives the window manager time to publish the new
 * foreground while retaining the same independent proof requirement.
 */
async function waitForForegroundHandoff(
  target: { windowId: string; matchedTitle?: string | null } | { titleKeyword: string },
  timeoutMs = 400,
): Promise<ForegroundHandoffProof> {
  const deadline = performance.now() + timeoutMs;
  let proof = 'windowId' in target
    ? await observeForegroundHandoffById(target.windowId, target.matchedTitle ?? null)
    : await observeForegroundHandoff(target.titleKeyword);
  if (proof.verified || proof.evidence === 'unavailable') return proof;
  let delayMs = 8;
  while (performance.now() < deadline) {
    await sleep(Math.min(delayMs, Math.max(1, deadline - performance.now())));
    proof = 'windowId' in target
      ? await observeForegroundHandoffById(target.windowId, target.matchedTitle ?? null)
      : await observeForegroundHandoff(target.titleKeyword);
    if (proof.verified || proof.evidence === 'unavailable') return proof;
    delayMs = Math.min(40, Math.ceil(delayMs * 1.7));
  }
  return proof;
}

export const switchWindowTool = defineTool({
  name: 'switch_window',
  description: 'Brings a specific application window to the foreground. Provide exactly one target: ' +
    'a title keyword, or a freshly observed windowId returned by list_windows for duplicate-title and same-process windows. ' +
    'Exact-ID switching rechecks process identity and fails closed if the target changed or was not observed.',
  parameters: {
    titleKeyword: {
      type: 'string',
      description: 'A keyword in the window title to search for (e.g., "Chrome", "Word", "Terminal").',
    },
    windowId: {
      type: 'string',
      description: 'Freshly observed exact window identity from list_windows, for example "win32:12345", "x11:12345", or "macos:12345".',
    },
  },
  output: {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: value }],
  },
  async execute(args) {
    const hasTitle = args.titleKeyword !== undefined;
    const hasId = args.windowId !== undefined;
    if (hasTitle === hasId) {
      return toolErr(
        'Window switch',
        'Provide exactly one of titleKeyword or windowId.',
        'Call list_windows for stable identities, then retry with one unambiguous target.',
      );
    }
    if (hasTitle && (typeof args.titleKeyword !== 'string' || !args.titleKeyword.trim())) {
      return toolErr('Window switch', 'titleKeyword must be a non-blank string.', 'Retry with one observed title keyword.');
    }
    if (hasId && (typeof args.windowId !== 'string' || !args.windowId.trim())) {
      return toolErr('Window switch', 'windowId must be a non-blank string.', 'Call list_windows and retry with an exact window_id.');
    }
    const titleKeyword = hasTitle && typeof args.titleKeyword === 'string' ? args.titleKeyword.trim() : '';
    const windowId = hasId && typeof args.windowId === 'string' ? args.windowId.trim() : '';
    const targetLabel = hasId ? `window id "${windowId}"` : `title keyword "${titleKeyword}"`;
    try {
      const switched = hasId
        ? await system.switchWindowById(windowId)
        : await system.switchWindowByTitle(titleKeyword);
      const matchedTitle = switched.matched ?? null;

      // matched 只证明选择阶段；动作后必须独立观察前台身份。轮询在
      // 原生身份已更新时立即结束，慢窗口仍受 400ms 上限约束。
      const proof = hasId
        ? await waitForForegroundHandoff({ windowId, matchedTitle })
        : await waitForForegroundHandoff({ titleKeyword });

      if (proof.evidence !== 'unavailable' && !proof.verified) {
        if (!hasId) {
          return toolErr(
            `Window switch API succeeded, but the foreground title does NOT contain "${titleKeyword}".`,
            `Foreground title bar reads: "${proof.foreground_title}"`,
            'The switch may have landed on the wrong window, or the keyword does not match the localized title ' +
              '(e.g. Chinese Windows uses 记事本/计算器). Observe the current foreground before any further input; ' +
              'use an observed target title rather than cycling through unrelated windows.',
          );
        }
        return toolErr(
          `Window switch API succeeded, but the foreground window id does NOT match "${windowId}".`,
          `Foreground window id reads: "${proof.foreground_window_id ?? 'unavailable'}".`,
          'Observe the current foreground before further input; do not assume the requested window is focused ' +
            'and do not cycle through unrelated windows.',
          { focus_handoff: proof },
        );
      }
      return toolOk(
        proof.verified
          ? hasId ? `Switched to window id "${windowId}".` : `Switched to window containing "${titleKeyword}".`
          : `Window switch API succeeded for ${targetLabel}, but foreground handoff is unverified.`,
        hasId
          ? { matched_window_id: windowId, matched_title: matchedTitle, focus_handoff: proof }
          : { matched_keyword: titleKeyword, focus_handoff: proof },
        proof.verified
          ? "Call 'take_screenshot' to confirm the expected window is now in the foreground."
          : "Call 'take_screenshot' to identify the actual foreground window before any further input; " +
            'do not assume the requested target is focused and do not cycle through unrelated windows.',
      );
    } catch (error: any) {
      return toolErr(
        `Window switch (${targetLabel}) failed.`,
        error.message,
        'Observe the current foreground before further input. A failed response does not prove that ' +
          'activation was undelivered; do not cycle through unrelated windows as a substitute.',
      );
    }
  },
});
