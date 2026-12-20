import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  approval,
  computeTargetDigest,
  escrowBlockOf,
  resetApproval,
  setConfirmCodeChannel,
  type ConfirmCodeDelivery,
} from '../src/approval.ts';
import { pending } from '../src/approval.registry.ts';
import {
  createEscrowFileStorage,
  reversalEscrow,
  type ReversalPlan,
} from '../src/reversalEscrow.ts';
import {
  normalizeReversalPlanBinding,
  sanitizeReversalPlanBinding,
} from '../src/reversalPlanBinding.ts';
import { gateByReversibility, laneAnchorOf } from '../src/tools/actionSpine.ts';

const dirs: string[] = [];
let clock = 1_000;
let executions = 0;

beforeEach(() => {
  resetApproval();
  reversalEscrow.reset();
  setConfirmCodeChannel(null);
  clock = 1_000;
  executions = 0;
});

afterEach(() => {
  resetApproval();
  reversalEscrow.reset();
  setConfirmCodeChannel(null);
  for (const dir of dirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'escrow-binding-'));
  dirs.push(dir);
  return dir;
}

function arm(walFile?: string): void {
  reversalEscrow.arm({
    now: () => clock,
    storage: walFile === undefined ? null : createEscrowFileStorage(walFile),
    hashPort: { capture: async () => '0'.repeat(64) },
    executorPort: { execute: async () => { executions++; return { ok: true }; } },
    hotkeyPort: { send: async () => ({ ok: true }) },
  });
}

function grantedToken(description = 'delete file'): string {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(delivery => { deliveries.push({ ...delivery }); });
  const requested = approval.request(description, { maxAttempts: 3 });
  assert.ok(deliveries[0]);
  assert.equal(approval.grantDetailed(requested.token, true, {
    confirmCode: deliveries[0].confirmCode,
  }).ok, true);
  return requested.token;
}

function boundHint(overrides: Record<string, unknown> = {}) {
  return {
    tool: 'click_mouse',
    x: 0.25,
    y: 0.75,
    surface: 'host:1',
    target_description: 'delete order',
    ...overrides,
  } as const;
}

test('durable binding helper accepts only canonical surfaces and derives a secret-safe digest', () => {
  assert.deepEqual(normalizeReversalPlanBinding({ surface: 'host:0' }), {
    ok: true, binding: { surface: 'host:0' },
  });
  assert.deepEqual(normalizeReversalPlanBinding({ surface: 'android:emu-5554' }), {
    ok: true, binding: { surface: 'android:emu-5554' },
  });
  for (const surface of ['', 'host:-1', 'host:01', ' host:1', 'host:1 ', 'host:9007199254740992',
    'android:', 'android:bad serial', 'android:bad\nserial', `host:${'1'.repeat(300)}`]) {
    assert.equal(normalizeReversalPlanBinding({ surface }).ok, false, surface);
  }
  const hint = boundHint({ target_description: 'https://secret.example/ocr-text' });
  const normalized = normalizeReversalPlanBinding({ targetHint: hint });
  assert.equal(normalized.ok, true);
  if (!normalized.ok) return;
  assert.equal(normalized.binding.surface, 'host:1');
  assert.equal(normalized.binding.targetDigest, computeTargetDigest(hint));
  assert.equal(JSON.stringify(normalized.binding).includes('secret.example'), false);
  assert.equal(normalizeReversalPlanBinding({ surface: 'host:2', targetHint: hint }).ok, false);
  assert.equal(normalizeReversalPlanBinding({ targetHint: { tool: '' } }).ok, false);
});

test('durable binding WAL sanitizer rejects malformed declared fields instead of downgrading', () => {
  assert.deepEqual(sanitizeReversalPlanBinding({}), {});
  assert.deepEqual(sanitizeReversalPlanBinding({ surface: 'host:1', targetDigest: 'a'.repeat(64) }), {
    surface: 'host:1', targetDigest: 'a'.repeat(64),
  });
  for (const raw of [
    { surface: 'host:01' }, { surface: ' host:1' }, { surface: 'host:1\n' },
    { surface: 1 }, { targetDigest: 'A'.repeat(64) }, { targetDigest: 'a'.repeat(63) },
    { targetDigest: null },
  ]) {
    assert.equal(sanitizeReversalPlanBinding(raw), null, JSON.stringify(raw));
  }
});

test('old mint calls remain unbound and keep legacy dispatch behavior', async () => {
  arm();
  const token = grantedToken();
  const minted = await reversalEscrow.mintPlan({
    semantics: 'file-delete', approvalToken: token, tool: 'click_mouse',
  });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  assert.equal(minted.plan.surface, undefined);
  assert.equal(minted.plan.targetDigest, undefined);
  assert.equal(approval.beginAttempt(token, {
    escrow: { planId: minted.plan.planId, semantics: 'file-delete' },
  }), true);
  assert.equal(approval.status(token).attempts, 1);
  assert.equal(pending.get(token)?.inFlight, 1);
  approval.abortPreDispatch(token, {
    planId: minted.plan.planId, releaseReservation: true, reason: 'test-cleanup',
  });
  await reversalEscrow.idle();
});

test('mint persists canonical surface and target digest through WAL and ledger', async () => {
  const wal = join(tempDir(), 'escrow-wal.jsonl');
  arm(wal);
  const token = grantedToken();
  const hint = boundHint({ target_description: 'https://secret.example/ocr-text' });
  const minted = await reversalEscrow.mintPlan({
    semantics: 'file-delete', approvalToken: token, tool: 'click_mouse',
    surface: 'host:1', targetHint: hint,
  });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  assert.equal(minted.plan.surface, 'host:1');
  assert.equal(minted.plan.targetDigest, computeTargetDigest(hint));
  const walText = readFileSync(wal, 'utf8');
  assert.match(walText, /"surface":"host:1"/);
  assert.match(walText, /"targetDigest":"[0-9a-f]{64}"/);
  assert.equal(walText.includes('secret.example'), false);
  await reversalEscrow.settleVerified(token);
  await reversalEscrow.idle();

  reversalEscrow.reset();
  arm(wal);
  const record = reversalEscrow.dumpLedger().find(row => row.planId === minted.plan.planId);
  assert.equal(record?.outcome, 'verified');
  assert.equal(record?.surface, 'host:1');
  assert.equal(record?.targetDigest, computeTargetDigest(hint));
});

test('invalid or conflicting mint bindings fail closed with zero plans', async () => {
  arm();
  const hint = boundHint();
  for (const input of [
    { surface: 'host:01' },
    { surface: 'host:2', targetHint: hint },
    { targetHint: { tool: '' } },
    { targetHint: { ...hint, surface: 'host:01' } },
  ]) {
    const minted = await reversalEscrow.mintPlan({
      semantics: 'file-delete', tool: 'click_mouse', ...input,
    });
    assert.equal(minted.ok, false);
    if (!minted.ok) assert.equal(minted.reason, 'invalid-binding');
    assert.deepEqual(reversalEscrow.dumpInFlight(), []);
  }
});

test('dispatch gate accepts the exact bound surface and target before reserving', async () => {
  arm();
  const token = grantedToken();
  const hint = boundHint();
  const minted = await reversalEscrow.mintPlan({
    semantics: 'file-delete', approvalToken: token, tool: 'click_mouse',
    surface: 'host:1', targetHint: hint,
  });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  assert.equal(approval.beginAttempt(token, {
    target: hint,
    escrow: { planId: minted.plan.planId, semantics: 'file-delete' },
  }), true);
  assert.equal(approval.status(token).attempts, 1);
  assert.equal(pending.get(token)?.inFlight, 1);
  approval.abortPreDispatch(token, {
    planId: minted.plan.planId, releaseReservation: true, reason: 'test-cleanup',
  });
  await reversalEscrow.idle();
});

test('dispatch gate rejects cross-surface, missing-target, and wrong-target calls with zero ledger side effects', async () => {
  arm();
  const token = grantedToken();
  const hint = boundHint();
  const minted = await reversalEscrow.mintPlan({
    semantics: 'file-delete', approvalToken: token, tool: 'click_mouse',
    surface: 'host:1', targetHint: hint,
  });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  const escrow = { planId: minted.plan.planId, semantics: 'file-delete', surface: 'host:1' };

  assert.equal(approval.beginAttempt(token, {
    target: boundHint({ surface: 'host:2' }), escrow,
  }), false);
  assert.equal(escrowBlockOf()?.reason, 'plan-surface-mismatch');
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(pending.get(token)?.inFlight ?? 0, 0);

  assert.equal(approval.beginAttempt(token, { escrow }), false);
  assert.equal(escrowBlockOf()?.reason, 'plan-target-required');
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(pending.get(token)?.inFlight ?? 0, 0);

  assert.equal(approval.beginAttempt(token, {
    target: boundHint({ x: 0.26 }), escrow,
  }), false);
  assert.equal(escrowBlockOf()?.reason, 'plan-target-mismatch');
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(pending.get(token)?.inFlight ?? 0, 0);
  assert.equal(JSON.stringify(escrowBlockOf()).includes(minted.plan.targetDigest ?? ''), false);

  assert.equal(approval.beginAttempt(token, {
    target: boundHint({ surface: 'host:2' }),
    escrow: { ...escrow, targetHint: hint },
  }), false);
  assert.equal(escrowBlockOf()?.reason, 'plan-surface-mismatch');
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(pending.get(token)?.inFlight ?? 0, 0);
});

test('same-token re-mint replaces the binding and stale settlement cannot close the newer plan', async () => {
  arm();
  const token = grantedToken();
  const firstHint = boundHint({ surface: 'host:1' });
  const secondHint = boundHint({ surface: 'host:2', x: 0.4 });
  const first = await reversalEscrow.mintPlan({
    semantics: 'file-delete', approvalToken: token, tool: 'click_mouse',
    surface: 'host:1', targetHint: firstHint,
  });
  const second = await reversalEscrow.mintPlan({
    semantics: 'file-delete', approvalToken: token, tool: 'click_mouse',
    surface: 'host:2', targetHint: secondHint,
  });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.notEqual(first.plan.planId, second.plan.planId);
  assert.deepEqual(reversalEscrow.dumpInFlight().map(plan => plan.planId), [second.plan.planId]);
  assert.equal(reversalEscrow.dumpLedger().find(row => row.planId === first.plan.planId)?.trigger, 'superseded');
  assert.equal(approval.beginAttempt(token, {
    target: secondHint,
    escrow: { planId: second.plan.planId, semantics: 'file-delete' },
  }), true);
  approval.abortPreDispatch(token, {
    planId: first.plan.planId, releaseReservation: false, reason: 'stale-test-settlement',
  });
  assert.equal(pending.get(token)?.inFlight, 1);
  assert.deepEqual(reversalEscrow.dumpInFlight().map(plan => plan.planId), [second.plan.planId]);
  approval.abortPreDispatch(token, {
    planId: second.plan.planId, releaseReservation: true, reason: 'test-cleanup',
  });
  await reversalEscrow.idle();
});

test('crash recovery preserves binding metadata for human attention and never auto-compensates', async () => {
  const wal = join(tempDir(), 'escrow-wal.jsonl');
  arm(wal);
  const token = grantedToken();
  const hint = boundHint();
  const minted = await reversalEscrow.mintPlan({
    semantics: 'file-delete', approvalToken: token, tool: 'click_mouse',
    surface: 'host:1', targetHint: hint,
  });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;

  reversalEscrow.reset();
  arm(wal);
  assert.deepEqual(reversalEscrow.recover(), { recovered: 1, pendingHumanAttention: 1 });
  assert.equal(executions, 0);
  const record = reversalEscrow.dumpLedger().find(row => row.planId === minted.plan.planId);
  assert.equal(record?.outcome, 'recovered-human-attention');
  assert.equal(record?.surface, 'host:1');
  assert.equal(record?.targetDigest, computeTargetDigest(hint));
});

test('malformed binding WAL row is skipped while a later good row still recovers', async () => {
  arm();
  const hint = boundHint();
  const minted = await reversalEscrow.mintPlan({
    semantics: 'file-delete', tool: 'click_mouse', surface: 'host:1', targetHint: hint,
  });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  const good: ReversalPlan = { ...minted.plan, planId: 'ESC-GOODBINDING01' };
  const bad: ReversalPlan = { ...minted.plan, planId: 'ESC-BADBINDING001', surface: 'host:01' };
  reversalEscrow.reset();

  const wal = join(tempDir(), 'escrow-wal.jsonl');
  writeFileSync(wal, [
    JSON.stringify({ wal: 'dsh-escrow-wal', version: 2 }),
    JSON.stringify({ planId: bad.planId, event: 'mint', ts: 1, payload: { plan: bad } }),
    JSON.stringify({ planId: good.planId, event: 'mint', ts: 1, payload: { plan: good } }),
  ].join('\n') + '\n', 'utf8');
  arm(wal);
  assert.deepEqual(reversalEscrow.recover(), { recovered: 1, pendingHumanAttention: 1 });
  assert.equal(reversalEscrow.stats().walSkippedLines, 1);
  assert.equal(executions, 0);
  const rows = reversalEscrow.dumpLedger();
  assert.deepEqual(rows.map(row => row.planId), [good.planId]);
  assert.equal(rows[0]?.surface, 'host:1');
  assert.equal(rows[0]?.targetDigest, computeTargetDigest(hint));
});

test('binding metadata never persists raw typed text, URLs, OCR strings, or hotkey secrets', async () => {
  const wal = join(tempDir(), 'escrow-wal.jsonl');
  arm(wal);
  const secrets = [
    'typed-text-super-secret',
    'https://secret.example/ocr-target',
    'secret-hotkey-label',
  ];
  const mints = [
    await reversalEscrow.mintPlan({
      semantics: 'file-delete', tool: 'click_mouse', surface: 'host:1',
      targetHint: boundHint({ target_description: secrets[1] }),
    }),
    await reversalEscrow.mintPlan({
      semantics: 'text-input', tool: 'type_text',
      targetHint: { tool: 'type_text', text: secrets[0] },
    }),
    await reversalEscrow.mintPlan({
      semantics: 'file-write', tool: 'press_hotkey',
      targetHint: { tool: 'press_hotkey', keys: ['ctrl', 'secret-key'] },
    }),
  ];
  assert.ok(mints.every(mint => mint.ok));
  const persisted = JSON.stringify(mints) + readFileSync(wal, 'utf8');
  for (const secret of secrets) assert.equal(persisted.includes(secret), false, secret);
});

test('shared reversibility spine propagates binding and exposes only surface plus target_bound', async () => {
  arm();
  const token = grantedToken();
  const hint = boundHint();
  const gate = await gateByReversibility({ enableReversibilityLanes: true }, {
    tool: 'click_mouse', description: 'delete order', approvalToken: token,
    enforceEscrow: true, surface: 'host:1', targetHint: hint,
  });
  assert.equal(gate.applied, true);
  if (!gate.applied) return;
  assert.equal(gate.surface, 'host:1');
  assert.equal(gate.targetBound, true);
  const anchor = laneAnchorOf(gate)!;
  assert.equal(anchor.surface, 'host:1');
  assert.equal(anchor.target_bound, true);
  assert.equal(JSON.stringify(anchor).includes(computeTargetDigest(hint) ?? ''), false);
  await reversalEscrow.settleVerified(token);
  await reversalEscrow.idle();
});
