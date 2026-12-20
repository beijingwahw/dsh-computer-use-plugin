import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config as ConfigSchema, type Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import { contextManager } from '../src/contextManager.ts';
import { landmarkContentDigest, uiMemory } from '../src/uiMemory.ts';
import {
  memoryProvenanceLedger,
  resetMemoryProvenanceForTests,
  type MemoryOrigin,
  type MemoryProvenanceBinding,
} from '../src/memoryProvenance.ts';
import { createClickMouseTool } from '../src/tools/clickMouse.ts';

const resolve = ConfigSchema as unknown as (input?: Record<string, unknown>) => Config;

function config(overrides: Partial<Config> = {}): Config {
  return resolve({
    dryRun: false,
    enableApprovalGate: false,
    enableRiskGate: false,
    verifyActions: false,
    enableNotarizationLock: false,
    enableOcr: false,
    autoRemember: false,
    regionVerifyRadius: 0,
    clickFocusGuard: false,
    enableInteractivityProbe: false,
    actionSpineLifecycle: false,
    autonomyMemoryProvenance: true,
    ...overrides,
  });
}

function register(id: string, origin: MemoryOrigin, contentDigest: string, parents: string[] = []) {
  const result = memoryProvenanceLedger.register({
    version: 1, id, origin, parents, contentDigest, createdAt: 100, evidenceRefs: [],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.record!;
}

function bind(landmark: ReturnType<typeof uiMemory.remember>, record = register(`ui-${landmark.id}`, 'system', landmarkContentDigest(landmark))) {
  const provenance: MemoryProvenanceBinding = {
    nodeId: record.id, nodeDigest: record.digest, contentDigest: record.contentDigest,
  };
  assert.equal(uiMemory.bindProvenance(landmark.id, provenance), true);
  return provenance;
}

async function click(args: Record<string, unknown>, overrides: Partial<Config> = {}) {
  const tool = createClickMouseTool(config(overrides)) as unknown as { execute: (a: unknown) => Promise<string> };
  return JSON.parse(await tool.execute(args));
}

test('memory provenance click gate: default off preserves legacy dispatch and output shape', async t => {
  uiMemory.reset();
  resetMemoryProvenanceForTests();
  contextManager.reset();
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 100, height: 100 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const landmark = uiMemory.remember('Delete report', 0.5, 0.5);
  bind(landmark, register('external', 'external', landmarkContentDigest(landmark)));
  const out = await click({ x: 0.5, y: 0.5, target_description: 'Delete report', from_memory_id: landmark.id }, { autonomyMemoryProvenance: false });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(clicks, 1);
  assert.equal(Object.hasOwn(out, 'memory_provenance'), false);
});

test('memory provenance click gate: external and derived-external memory block destructive dispatch', async t => {
  uiMemory.reset();
  resetMemoryProvenanceForTests();
  contextManager.reset();
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 100, height: 100 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const landmark = uiMemory.remember('Delete report', 0.5, 0.5);
  const contentDigest = landmarkContentDigest(landmark);
  const external = register('external', 'external', contentDigest);
  const derived = register('derived', 'system', contentDigest, ['external']);
  assert.equal(derived.authority, 'external');
  bind(landmark, derived);

  const out = await click({ x: 0.5, y: 0.5, target_description: 'Delete report', from_memory_id: landmark.id });
  assert.equal(out.status, 'FAILED');
  assert.match(out.state_anchor.error, /external-ancestry/);
  assert.equal(clicks, 0);
  assert.equal(external.authority, 'external');
});

test('memory provenance click gate: trusted destructive memory and benign external recall remain usable', async t => {
  uiMemory.reset();
  resetMemoryProvenanceForTests();
  contextManager.reset();
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 100, height: 100 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const trusted = uiMemory.remember('Delete report', 0.5, 0.5);
  bind(trusted);
  const trustedOut = await click({ x: 0.5, y: 0.5, target_description: 'Delete report', from_memory_id: trusted.id });
  assert.equal(trustedOut.status, 'SUCCESS');
  assert.equal(trustedOut.memory_provenance.authority, 'trusted');
  assert.equal(clicks, 1);

  const benign = uiMemory.remember('Open report', 0.4, 0.4);
  bind(benign, register('external-benign', 'external', landmarkContentDigest(benign)));
  const benignOut = await click({ x: 0.4, y: 0.4, target_description: 'Open report', from_memory_id: benign.id });
  assert.equal(benignOut.status, 'SUCCESS');
  assert.equal(benignOut.memory_provenance.reason_code, 'benign-recall');
  assert.equal(clicks, 2);
});

test('memory provenance click gate: missing provenance and digest drift fail closed for sensitive actions', async t => {
  uiMemory.reset();
  resetMemoryProvenanceForTests();
  contextManager.reset();
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 100, height: 100 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const unknown = uiMemory.remember('Password field', 0.5, 0.5);
  const missing = await click({ x: 0.5, y: 0.5, target_description: 'Password field', from_memory_id: unknown.id });
  assert.equal(missing.status, 'FAILED');
  assert.match(missing.state_anchor.error, /provenance-missing/);
  assert.equal(clicks, 0);

  const drifted = uiMemory.remember('Delete report', 0.4, 0.4);
  const provenance = bind(drifted);
  drifted.provenance = { ...provenance, contentDigest: 'f'.repeat(64) };
  const mismatch = await click({ x: 0.4, y: 0.4, target_description: 'Delete report', from_memory_id: drifted.id });
  assert.equal(mismatch.status, 'FAILED');
  assert.match(mismatch.state_anchor.error, /memory-content-mismatch/);
  assert.equal(clicks, 0);
});
