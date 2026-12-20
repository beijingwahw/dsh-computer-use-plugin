// R27 seq=112 回归：陈旧 click-tracked 锚 + UIA 焦点值布尔核验。
// 全离线：假物理端口返回 value_match，假 OCR 返回不匹配；UIA 命中必须压过 OCR 误报。
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

import type { Config } from '../src/config.ts';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import { focusTracker } from '../src/focusTracker.ts';
import { _resetWindowFocusGuardForTest } from '../src/windowFocusGuard.ts';
import { createTypeTextTool } from '../src/tools/typeText.ts';
import { _setServerOcrFailedAt_forTest, setSemanticVlmOptions } from '../src/textReader.ts';

const CFG = {
  maxTextLength: 1000, focusMaxAgeMs: 60_000,
  enableRiskGate: false, riskPatterns: '', enableApprovalGate: false, dangerPatterns: '',
  verifyActions: true, dryRun: false, adaptiveSettle: false, actionSettleMs: 100,
  noopSimilarityThreshold: 0.97, regionVerifyRadius: 0.15,
  enableOcr: true, ocrLang: 'eng', enableActionDynamics: false,
} as unknown as Config;

const originalTypeText = system.typeText.bind(system);
const originalUiaValueVerificationAvailable = system.uiaValueVerificationAvailable.bind(system);
const originalRect = (system as unknown as Record<string, unknown>).getFocusedElementRect;
const originalIdentity = (system as unknown as Record<string, unknown>).getForegroundWindowIdentity;
let atomicParams: Record<string, unknown> | undefined;
let ocrRegions: Array<{ x: number; y: number; width: number; height: number }> = [];
let uiaSource: 'value-pattern' | 'text-pattern' | undefined = 'value-pattern';
let serviceVersion = '0.10.0';
let uiaValueVerification = true;
let adapter: Record<string, unknown>;

function installAdapter(version = serviceVersion, supportsUiaValueVerification = uiaValueVerification): void {
  uiaValueVerification = supportsUiaValueVerification;
  backend._setAdapterForTests(adapter as never, {
    ok: true, version, screen: { width: 1920, height: 1080 },
    execution_features: { uia_value_verification: supportsUiaValueVerification },
  } as never);
}

function matchedReceipt(source: 'value-pattern' | 'text-pattern' = 'value-pattern') {
  return {
    typed_chars: 7,
    value_match: {
      available: true, matched: true, reason: 'matched',
      control_type: source === 'text-pattern' ? 'DocumentControl' : 'EditControl',
      source,
    },
  };
}

beforeEach(() => {
  focusTracker.clear();
  _resetWindowFocusGuardForTest();
  atomicParams = undefined;
  ocrRegions = [];
  uiaSource = 'value-pattern';
  serviceVersion = '0.10.0';
  uiaValueVerification = true;
  _setServerOcrFailedAt_forTest(0);
  setSemanticVlmOptions(null);
  focusTracker.set(0.7, 0.98); // r27：陈旧点击记账落在任务栏
  system.uiaValueVerificationAvailable = () => uiaValueVerification;
  (system as unknown as Record<string, unknown>).getFocusedElementRect = async () => ({
    available: true,
    rect: { x: 0.3, y: 0.2, width: 0.4, height: 0.1 },
    control_type: 'EditControl',
  });
  adapter = {
    takeScreenshot: async (args: { surface?: string } = {}) => ({
      ok: true,
      value: {
        transport: 'base64', name: '', size: 1, shape: [1, 1, 3], dtype: 'uint8',
        stride: 0, format: 'png', width: 1, height: 1, captured_at: 1,
        image_base64: 'eA==', dhash: '0000000000000000', phash: null,
        region_dhash: '0000000000000000', unchanged: false, frame_id: 1,
        surface: args.surface ?? null,
      },
    }),
    health: async () => ({
      ok: true,
      value: { ok: true, version: '0.10.0', screen: { width: 1920, height: 1080 } },
    }),
    atomicAction: async (args: { params: Record<string, unknown> }) => {
      atomicParams = args.params;
      return {
        ok: true,
        value: {
          verb: 'type_text',
          before: { dhash: '0000000000000000', region_dhash: '0000000000000000', frame_id: 1 },
          after: {
            stable: true, dhash: '0000000000000000', region_dhash: '0000000000000000',
            region_dhash2: null, frame_id: 2, stable_distance: 0, polls: 1, elapsed_ms: 1,
          },
          receipt: {
            typed_chars: 7,
            ...(args.params.verify_value === true ? {
              value_match: {
                available: true, matched: true, reason: 'matched',
                control_type: uiaSource === 'text-pattern' ? 'DocumentControl' : 'EditControl',
                ...(uiaSource ? { source: uiaSource } : {}),
              },
            } : {}),
          },
        },
      };
    },
    getUiTree: async (args: { region: { x: number; y: number; width: number; height: number } }) => {
      ocrRegions.push(args.region);
      return {
        ok: true,
        value: {
          funnel_depth: 'L2',
          elements: [{
            name: 'UNRELATED-CAPTION', source: 'L2-ocr',
            rect: { x: args.region.x, y: args.region.y, width: 0.05, height: 0.03 },
          }],
        },
      };
    },
  } as never;
  installAdapter();
});

afterEach(() => {
  system.typeText = originalTypeText;
  system.uiaValueVerificationAvailable = originalUiaValueVerificationAvailable;
  const host = system as unknown as Record<string, unknown>;
  if (originalIdentity === undefined) delete host.getForegroundWindowIdentity;
  else host.getForegroundWindowIdentity = originalIdentity;
  backend._setAdapterForTests(null);
  focusTracker.clear();
  _resetWindowFocusGuardForTest();
  _setServerOcrFailedAt_forTest(0);
  setSemanticVlmOptions(null);
});

after(() => {
  system.typeText = originalTypeText;
  system.uiaValueVerificationAvailable = originalUiaValueVerificationAvailable;
  const host = system as unknown as Record<string, unknown>;
  if (originalRect === undefined) delete host.getFocusedElementRect;
  else host.getFocusedElementRect = originalRect;
  if (originalIdentity === undefined) delete host.getForegroundWindowIdentity;
  else host.getForegroundWindowIdentity = originalIdentity;
});

test('R27 seq=112: UIA value match overrides stale-anchor OCR mismatch', async () => {
  const out = JSON.parse(String(await createTypeTextTool(CFG).execute({ text: 'notepad' })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(atomicParams?.verify_value, true, '验证路径必须显式请求 UIA 值核验');
  assert.equal(out.state_anchor.effect.focus_source, 'uia-focused-element');
  assert.equal(out.state_anchor.uia_value_match.matched, true);
  assert.equal(out.state_anchor.uia_value_match.source, 'value-pattern');
  assert.equal(out.state_anchor.typed_semantic.confirmed, true);
  assert.equal(out.state_anchor.typed_semantic.source, 'value-pattern');
  assert.equal(out.state_anchor.typed_semantic.scope, 'uia-focused-value');
  assert.equal(out.state_anchor.typed_semantic.ocr.confirmed, false, 'OCR 误报仍如实披露为辅助证据');
  assert.equal(out.state_anchor.verified_fact.evidence, 'type_text·UIA-value');
  assert.doesNotMatch(out.next_step, /SEMANTIC MISMATCH/);
  assert.match(out.next_step, /CONFIRMED in the focused control by UIA ValuePattern/);
  assert.ok(ocrRegions.length === 1, 'OCR 仍独立采样，但不再能否决 UIA 成功证据');
  assert.ok(ocrRegions[0]!.y < 0.5, 'OCR 区域必须跟随 UIA 焦点而非任务栏陈旧点击位');
});

test('UIA TextPattern source is disclosed in receipt and VERIFIED wording', async () => {
  uiaSource = 'text-pattern';
  const out = JSON.parse(String(await createTypeTextTool(CFG).execute({ text: 'document text' })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.uia_value_match.source, 'text-pattern');
  assert.equal(out.state_anchor.typed_semantic.source, 'text-pattern');
  assert.match(out.next_step, /CONFIRMED in the focused control by UIA TextPattern/);
  assert.doesNotMatch(out.next_step, /UIA ValuePattern/);
});

test('type_text lifecycle keeps atomic UIA verification and output semantics', async () => {
  const out = JSON.parse(String(await createTypeTextTool({ ...CFG, actionSpineLifecycle: true } as Config).execute({ text: 'notepad' })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(atomicParams?.verify_value, true);
  assert.equal(out.state_anchor.uia_value_match.matched, true);
  assert.equal(out.state_anchor.typed_semantic.confirmed, true);
  assert.equal(out.state_anchor.verified_fact.evidence, 'type_text·UIA-value');
});

test('type_text lifecycle routes explicit surface through the guarded legacy boundary', async () => {
  installAdapter('0.7.0');
  const calls: unknown[][] = [];
  system.typeText = (async (...args: unknown[]) => {
    calls.push(args);
    await (args[3] as (() => Promise<void>) | undefined)?.();
    return matchedReceipt();
  }) as typeof system.typeText;
  const out = JSON.parse(String(await createTypeTextTool({ ...CFG, actionSpineLifecycle: true } as Config).execute({
    text: 'surface text', surface: 'host:0',
  })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.[2], 'host:0');
  assert.equal(typeof calls[0]?.[3], 'function');
  assert.equal(calls[0]?.[5], true);
  assert.equal(out.state_anchor.surface, 'host:0');
  assert.equal(out.state_anchor.uia_value_match.matched, true);
});

test('type_text lifecycle never requests host UIA verification for Android', async () => {
  installAdapter('0.7.0');
  const calls: unknown[][] = [];
  system.typeText = (async (...args: unknown[]) => {
    calls.push(args);
    await (args[3] as (() => Promise<void>) | undefined)?.();
    return { typed_chars: 7 };
  }) as typeof system.typeText;
  const out = JSON.parse(String(await createTypeTextTool({ ...CFG, actionSpineLifecycle: true } as Config).execute({
    text: 'android text', surface: 'android:emu-5554',
  })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.[2], 'android:emu-5554');
  assert.notEqual(calls[0]?.[5], true);
  assert.equal(out.state_anchor.uia_value_match, undefined);
});

test('legacy UIA value receipt without source keeps ValuePattern wording', async () => {
  uiaSource = undefined;
  const out = JSON.parse(String(await createTypeTextTool(CFG).execute({ text: 'legacy text' })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.uia_value_match.source, undefined);
  assert.equal(out.state_anchor.typed_semantic.source, undefined);
  assert.match(out.next_step, /CONFIRMED in the focused control by UIA ValuePattern/);
});

test('legacy fallback consumes UIA value receipt when atomic path is unavailable', async () => {
  installAdapter('0.7.0');
  const calls: unknown[][] = [];
  system.typeText = (async (...args: unknown[]) => {
    calls.push(args);
    return matchedReceipt('text-pattern');
  }) as typeof system.typeText;
  const out = JSON.parse(String(await createTypeTextTool(CFG).execute({ text: 'notepad' })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(atomicParams, undefined, '旧服务版本不得进入原子动作路径');
  assert.deepEqual(calls, [['notepad', false, undefined, undefined, undefined, true]]);
  assert.equal(out.state_anchor.uia_value_match.matched, true);
  assert.equal(out.state_anchor.uia_value_match.source, 'text-pattern');
  assert.equal(out.state_anchor.typed_semantic.confirmed, true);
  assert.equal(out.state_anchor.typed_semantic.scope, 'uia-focused-value');
  assert.equal(out.state_anchor.typed_semantic.ocr.confirmed, false);
  assert.equal(out.state_anchor.verified_fact.evidence, 'type_text·UIA-value');
  assert.doesNotMatch(out.next_step, /SEMANTIC MISMATCH/);
  assert.match(out.next_step, /CONFIRMED in the focused control by UIA TextPattern/);
});

test('legacy fallback preserves explicit surface while requesting UIA verification', async () => {
  installAdapter('0.7.0');
  const calls: unknown[][] = [];
  system.typeText = (async (...args: unknown[]) => {
    calls.push(args);
    return matchedReceipt();
  }) as typeof system.typeText;
  const out = JSON.parse(String(await createTypeTextTool(CFG).execute({
    text: 'surface text', surface: 'host:0',
  })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.deepEqual(calls, [['surface text', false, 'host:0', undefined, undefined, true]]);
  assert.equal(out.state_anchor.surface, 'host:0');
  assert.equal(out.state_anchor.uia_value_match.matched, true);
});

test('legacy fallback keeps stable window identity in the verification request', async () => {
  installAdapter('0.7.0');
  const calls: unknown[][] = [];
  (system as unknown as Record<string, unknown>).getForegroundWindowIdentity = async () => ({
    title: 'Notepad', windowId: 'win32:42',
  });
  system.typeText = (async (...args: unknown[]) => {
    calls.push(args);
    return matchedReceipt();
  }) as typeof system.typeText;
  const out = JSON.parse(String(await createTypeTextTool({ ...CFG, typeFocusGuard: true } as Config).execute({
    text: 'identity text',
  })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.deepEqual(calls, [['identity text', false, undefined, undefined, 'win32:42', true]]);
  assert.equal(out.state_anchor.focus_guard.status, 'ok');
  assert.equal(out.state_anchor.uia_value_match.matched, true);
});

test('Android surface never requests host UIA value verification', async () => {
  installAdapter('0.10.0', true);
  const calls: unknown[][] = [];
  system.typeText = (async (...args: unknown[]) => {
    calls.push(args);
    return { typed_chars: 7 };
  }) as typeof system.typeText;
  const out = JSON.parse(String(await createTypeTextTool({ ...CFG, enableOcr: false } as Config).execute({
    text: 'android text', surface: 'android:emulator-5554',
  })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.deepEqual(calls, [['android text', false, 'android:emulator-5554']]);
  assert.equal(out.state_anchor.uia_value_match, undefined);
});

test('legacy fallback without UIA value capability keeps typing and omits verify_value', async () => {
  installAdapter('0.7.0', false);
  const calls: unknown[][] = [];
  system.typeText = (async (...args: unknown[]) => {
    calls.push(args);
    return { typed_chars: 7 };
  }) as typeof system.typeText;
  const out = JSON.parse(String(await createTypeTextTool({ ...CFG, enableOcr: false } as Config).execute({ text: 'notepad' })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.deepEqual(calls, [['notepad', false]], '旧服务不得收到静默忽略的 verify_value=true');
  assert.equal(out.state_anchor.uia_value_match, undefined);
});

test('atomic fallback without UIA value capability omits verify_value and receipt evidence', async () => {
  installAdapter('0.10.0', false);
  const out = JSON.parse(String(await createTypeTextTool({ ...CFG, enableOcr: false } as Config).execute({ text: 'notepad' })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(atomicParams?.verify_value, undefined, '原子路径同样按能力协商省略 UIA 核验');
  assert.equal(out.state_anchor.uia_value_match, undefined);
});

test('legacy fallback tolerates void and missing value_match receipts', async () => {
  installAdapter('0.7.0');
  for (const receipt of [undefined, { typed_chars: 7 }]) {
    system.typeText = (async () => receipt) as typeof system.typeText;
    const out = JSON.parse(String(await createTypeTextTool(CFG).execute({ text: 'x' })));
    assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
    assert.equal(out.state_anchor.uia_value_match, undefined);
  }
});

test('non-verifying type_text keeps the legacy call shape and ignores UIA receipts', async () => {
  const calls: unknown[][] = [];
  system.typeText = (async (...args: unknown[]) => {
    calls.push(args);
    return matchedReceipt();
  }) as typeof system.typeText;
  const out = JSON.parse(String(await createTypeTextTool({
    ...CFG, verifyActions: false, enableOcr: false,
  } as Config).execute({ text: 'plain' })));
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.deepEqual(calls, [['plain', false]]);
  assert.equal(out.state_anchor.uia_value_match, undefined);
  assert.equal(out.state_anchor.typed_semantic, undefined);
});
