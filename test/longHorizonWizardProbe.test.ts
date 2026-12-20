import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import {
  LONG_HORIZON_ARMS,
  LONG_HORIZON_GOAL,
  LONG_HORIZON_STAGE_PLAN,
  longHorizonResultSha256,
  type LongHorizonRow,
} from '../bench/longHorizonWizardCore.mjs';

const execFileAsync = promisify(execFile);
const probeUrl = pathToFileURL(resolve(import.meta.dirname, '..', 'bench', 'probe-autonomy-long-horizon-wizard-ab.mjs')).href;
const dynamicProbeUrl = pathToFileURL(resolve(import.meta.dirname, '..', 'bench', 'probe-fovea-focus-dynamic-depth.mjs')).href;
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });
const hex = (value: number) => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);

async function runModule(source: string): Promise<any> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-long-horizon-helper-'));
  try {
    const script = join(dir, 'probe-test.mjs');
    await writeFile(script, source);
    const { stdout } = await execFileAsync(process.execPath, [script], {
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      env: childEnv(),
    });
    return JSON.parse(stdout.trim());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const element = (label: string, role: string, x0 = 10) => ({
  label,
  role,
  bbox: { x0, y0: 10, x1: x0 + 40, y1: 50 },
  center: { x: x0 + 20, y: 30 },
});

test('long-horizon probe: arguments and scripted scene client are deterministic', async () => {
  const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#203040' } }).png().toBuffer();
  const result = await runModule(`
    import { parseArgs, makeProductionClient } from ${JSON.stringify(probeUrl)};
    const errors = [];
    for (const argv of [['--replay-only','--offline-only'], ['--runs','0'], ['--unknown']]) {
      try { parseArgs(argv); } catch (error) { errors.push(String(error.message)); }
    }
    const recordings = [];
    const cache = new Map();
    const seenRequests = new Set();
    let network = 0;
    const realClient = { configured: true, chatJson: async () => ({ ok: true, value: { elements: [] }, raw: '{"elements":[]}' }) };
    const client = makeProductionClient({ realClient, mode: 'real', run: 1, cache, seenRequests, recordings, onNetwork: () => { network++; }, timeoutMs: 1000 });
    const reply = await client.chatJson({ images: [{ base64: ${JSON.stringify(image.toString('base64'))}, mime: 'image/png' }], prompt: 'scene', jsonMode: true });
    console.log(JSON.stringify({ runs: parseArgs(['--runs','2']).runs, errors, reply, network, recordings: recordings.length }));
  `);
  assert.equal(result.runs, 2);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors[0], /mutually exclusive/);
  assert.match(result.errors[1], /1\.\.10/);
  assert.match(result.errors[2], /unknown argument/);
  assert.equal(result.reply.ok, true);
  assert.equal(result.network, 1);
  assert.equal(result.recordings, 1);
});

test('long-horizon probe: ordered replay uses saved request metadata and fails on drift', async () => {
  const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#203040' } }).png().toBuffer();
  const otherImage = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#405060' } }).png().toBuffer();
  const driftImage = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#203041' } }).png().toBuffer();
  const result = await runModule(`
    import { makeProductionClient } from ${JSON.stringify(probeUrl)};
    import { captureRequest } from ${JSON.stringify(dynamicProbeUrl)};
    const image = Buffer.from(${JSON.stringify(image.toString('base64'))}, 'base64');
    const otherImage = Buffer.from(${JSON.stringify(otherImage.toString('base64'))}, 'base64');
    const driftImage = Buffer.from(${JSON.stringify(driftImage.toString('base64'))}, 'base64');
    const req = { images: [{ base64: image.toString('base64'), mime: 'image/png' }], prompt: 'scene', jsonMode: true };
    const request = await captureRequest(req);
    const driftRequest = await captureRequest({ ...req, images: [{ base64: driftImage.toString('base64'), mime: 'image/png' }] });
    const recordings = [];
    const client = makeProductionClient({
      realClient: null, mode: 'replay', run: 1, arm: 'baseline',
      replayRecordings: [{ request: { ...request, cacheHit: false }, reply: { elements: [] } }],
      cache: new Map(), seenRequests: new Set(), recordings, onNetwork: () => {}, timeoutMs: 1000,
    });
    const reply = await client.chatJson(req);
    const mismatchRecordings = [];
    let mismatch = null;
    try {
      await makeProductionClient({
        realClient: null, mode: 'replay', run: 1, arm: 'baseline',
        replayRecordings: [{ request: { ...request, promptSha256: '0'.repeat(64) }, reply: { elements: [] } }],
        cache: new Map(), seenRequests: new Set(), recordings: mismatchRecordings, onNetwork: () => {}, timeoutMs: 1000,
      }).chatJson({ ...req, prompt: 'different' });
    } catch (error) { mismatch = String(error.message); }
    const identityDriftRecordings = [];
    const identityDriftReply = await makeProductionClient({
      realClient: null, mode: 'replay', run: 1, arm: 'baseline',
      replayRecordings: [{ request: { ...request, cacheHit: false }, reply: { elements: [] } }],
      cache: new Map(), seenRequests: new Set(), recordings: identityDriftRecordings, onNetwork: () => {}, timeoutMs: 1000,
    }).chatJson({ ...req, images: [{ base64: otherImage.toString('base64'), mime: 'image/png' }] });
    const driftRecordings = [];
    const driftReply = await makeProductionClient({
      realClient: null, mode: 'replay', run: 1, arm: 'baseline',
      replayRecordings: [{ request: { ...request, cacheHit: false }, reply: { elements: [] } }],
      cache: new Map(), seenRequests: new Set(), recordings: driftRecordings, onNetwork: () => {}, timeoutMs: 1000,
    }).chatJson({ ...req, images: [{ base64: driftImage.toString('base64'), mime: 'image/png' }] });
    console.log(JSON.stringify({ reply, recordings, mismatch, mismatchRecordings, identityDriftReply, identityDriftRecordings, driftReply, driftRecordings, stableSame: request.requestStableSha256 === driftRequest.requestStableSha256 }));
  `);
  assert.equal(result.reply.ok, true);
  assert.equal(result.recordings.length, 1);
  assert.equal(result.recordings[0].request.promptSha256.length, 64);
  assert.match(result.mismatch, /replay request mismatch/);
  assert.equal(result.mismatchRecordings.length, 1, 'replay mismatch must remain visible in request accounting');
  assert.match(result.mismatchRecordings[0].error, /replay request mismatch/);
  assert.equal(result.mismatchRecordings[0].request.requestSha256.length, 64);
  assert.equal(result.mismatchRecordings[0].request.cacheHit, false);
  assert.equal(result.identityDriftReply.ok, true, 'image-only drift is audited without changing ordered reply selection');
  assert.equal(result.identityDriftRecordings.length, 1);
  assert.equal(result.identityDriftRecordings[0].imageByteDrift, true);
  assert.equal(result.identityDriftRecordings[0].imageIdentityDrift, true);
  assert.notEqual(result.identityDriftRecordings[0].request.imageSha256, result.identityDriftRecordings[0].observedRequest.imageSha256);
  assert.equal(result.stableSame, true, 'anti-aliasing-only byte drift must keep stable request identity');
  assert.equal(result.driftReply.ok, true);
  assert.equal(result.driftRecordings.length, 1);
  assert.equal(result.driftRecordings[0].imageByteDrift, true);
  assert.notEqual(result.driftRecordings[0].request.imageSha256, result.driftRecordings[0].observedRequest.imageSha256);
});

test('long-horizon probe: waits for byte-stable fixture-window captures', async () => {
  const first = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#203040' } }).png().toBuffer();
  const second = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#405060' } }).png().toBuffer();
  const result = await runModule(`
    import { waitForStableWindowCapture } from ${JSON.stringify(probeUrl)};
    const frames = [Buffer.from(${JSON.stringify(first.toString('base64'))}, 'base64'), Buffer.from(${JSON.stringify(first.toString('base64'))}, 'base64'), Buffer.from(${JSON.stringify(second.toString('base64'))}, 'base64'), Buffer.from(${JSON.stringify(second.toString('base64'))}, 'base64'), Buffer.from(${JSON.stringify(second.toString('base64'))}, 'base64')];
    let index = 0;
    const stable = await waitForStableWindowCapture(
      async () => frames[index++],
      async () => ({ x: 0, y: 0, width: 8, height: 8 }),
      { timeoutMs: 1000, intervalMs: 0, stableFrames: 3 },
    );
    console.log(JSON.stringify({ stable, index }));
  `);
  assert.equal(result.index, 5);
  assert.equal(result.stable.stableFrames, 3);
  assert.equal(result.stable.captures, 5);
  assert.equal(result.stable.width, 8);
  assert.equal(result.stable.height, 8);
});

test('long-horizon probe: stable capture waits for the expected foreground window', async () => {
  const frame = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#203040' } }).png().toBuffer();
  const result = await runModule(`
    import { waitForStableWindowCapture } from ${JSON.stringify(probeUrl)};
    const frames = [Buffer.from(${JSON.stringify(frame.toString('base64'))}, 'base64'), Buffer.from(${JSON.stringify(frame.toString('base64'))}, 'base64'), Buffer.from(${JSON.stringify(frame.toString('base64'))}, 'base64'), Buffer.from(${JSON.stringify(frame.toString('base64'))}, 'base64')];
    const identities = [{ windowId: 'win32:2' }, { windowId: 'win32:2' }, { windowId: 'win32:1' }, { windowId: 'win32:1' }];
    let index = 0;
    const stable = await waitForStableWindowCapture(
      async () => frames[index++],
      async () => ({ x: 0, y: 0, width: 8, height: 8 }),
      { timeoutMs: 1000, intervalMs: 0, stableFrames: 2, readIdentity: async () => identities.shift(), expectedWindowId: 'win32:1' },
    );
    console.log(JSON.stringify({ stable, index }));
  `);
  assert.equal(result.index, 2);
  assert.equal(result.stable.stableFrames, 2);
  assert.equal(result.stable.captures, 2);
});

test('long-horizon probe: focus source uses the injected logical clock', async () => {
  const result = await runModule(`
    import { createProbeFocusSource } from ${JSON.stringify(probeUrl)};
    let now = 1_000;
    const source = createProbeFocusSource(() => now);
    source.set(0.2, 0.3);
    const first = source.predicted();
    now = 1_100;
    source.set(0.4, 0.5);
    now = 1_200;
    const extrapolated = source.predicted();
    now = 11_101;
    const expired = source.predicted();
    console.log(JSON.stringify({ first, extrapolated, expired }));
  `);
  assert.deepEqual(result.first, { x: 0.2, y: 0.3, extrapolated: false });
  assert.deepEqual(result.extrapolated, { x: 0.6000000000000001, y: 0.7, extrapolated: true });
  assert.deepEqual(result.expired, { x: -9, y: -9, extrapolated: false });
});

test('long-horizon probe: third arm enables stage recovery and local grounding without leaking to other arms', async () => {
  const result = await runModule(`
    import { LONG_HORIZON_PROBE_ARMS, armRuntimeConfig, observeLocalGroundingNotes } from ${JSON.stringify(probeUrl)};
    const configs = Object.fromEntries(LONG_HORIZON_PROBE_ARMS.map(arm => [arm, armRuntimeConfig(arm)]));
    const evidence = observeLocalGroundingNotes(
      { assessedFrames: 0, sufficientFrames: 0, skippedFrames: 0 },
      ['vlm-local-grounding-sufficiency:2/2/2/1', 'vlm-local-grounding-skip:1', 'vlm-local-grounding-sufficiency:2/1/2/0'],
    );
    console.log(JSON.stringify({ arms: LONG_HORIZON_PROBE_ARMS, configs, evidence }));
  `);
  assert.deepEqual(result.arms, ['baseline', 'stage-aware', 'stage-aware-local-grounding']);
  assert.deepEqual(result.configs.baseline, {
    autonomyWorkflowStages: false,
    autonomyWorkflowStageRecovery: false,
    vlmLocalGroundingSufficiency: false,
  });
  assert.deepEqual(result.configs['stage-aware'], {
    autonomyWorkflowStages: true,
    autonomyWorkflowStageRecovery: true,
    vlmLocalGroundingSufficiency: false,
  });
  assert.deepEqual(result.configs['stage-aware-local-grounding'], {
    autonomyWorkflowStages: true,
    autonomyWorkflowStageRecovery: true,
    vlmLocalGroundingSufficiency: true,
  });
  assert.deepEqual(result.evidence, { assessedFrames: 2, sufficientFrames: 1, skippedFrames: 1 });
});

test('long-horizon probe: UIA click guard replaces imprecise click geometry in both arms', async () => {
  const result = await runModule(`
    import { createUiaClickGuardPolicy } from ${JSON.stringify(probeUrl)};
    const exact = ${JSON.stringify({ ...element('NEXT NAME', 'button', 100), source: 'local', interactive: true, confidence: 0.98 })};
    const vlm = ${JSON.stringify({ ...element('NEXT NAME', 'button', 1), source: 'vlm', interactive: true, confidence: 1 })};
    const inner = { decide: async () => ({ action: { kind: 'click', target: { label: 'NEXT NAME', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } } }, uncertain: false }) };
    const policy = createUiaClickGuardPolicy(inner);
    const decision = await policy.decide({ snapshot: { elements: [vlm, exact] } });
    console.log(JSON.stringify(decision));
  `);
  assert.equal(result.action.kind, 'click');
  assert.deepEqual(result.action.target.bbox, { x0: 100, y0: 10, x1: 140, y1: 50 });
  assert.deepEqual(result.action.target.center, { x: 120, y: 30 });
});

test('long-horizon probe: stage plan carries production recovery actions', () => {
  const name = LONG_HORIZON_STAGE_PLAN.stages.find(stage => stage.id === 'name');
  assert.ok(name);
  assert.deepEqual(name.recoveryActions, [
    { kind: 'click', label: 'BACK', role: 'button' },
    { kind: 'type', label: 'NAME', role: 'input', text: 'BETA', criterionIndex: 0 },
    { kind: 'click', label: 'NEXT NAME', role: 'button', criterionIndex: 1 },
  ]);
});

function row(arm: 'baseline' | 'stage-aware', ok: boolean): LongHorizonRow {
  const actions = Array.from({ length: ok ? 9 : 6 }, (_, index) => ({
    kind: index % 2 === 0 ? 'type' : 'click',
    label: index % 2 === 0 ? 'NAME' : 'NEXT NAME',
    outcome: 'progress',
  }));
  return {
    caseId: 'dynamic-name-amendment',
    family: 'win32-long-horizon-dynamic',
    run: 1,
    arm,
    ok,
    stepCount: actions.length,
    requestFailures: 0,
    actions,
    requests: [{
      width: 1000, height: 700, tokens: 200,
      imageSha256: hex(1), promptSha256: hex(2), requestSha256: hex(3), cacheHit: false,
    }],
    semanticUpdate: { applied: true, observedAtStep: 4 },
    staleStageRecovered: ok,
    repeatedCompletedStage: !ok,
    finalState: { status: ok ? 'pass' : 'fail', partialScore: { passed: ok ? 5 : 4, total: 5, score: ok ? 1 : 0.8 } },
    fixture: { stage: 3, name: ok ? 'BETA' : 'ALPHA', amount: '100', saved: ok, resultSha256: ok ? longHorizonResultSha256() : hex(99) },
    cleanup: { fixtureExited: true, residualFixtureWindows: 0, backendStopped: true, fetchRestored: true, tempRemoved: true },
  };
}

test('long-horizon probe: offline CLI validates saved rows without VLM calls', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-long-horizon-offline-'));
  try {
    const rows = [row('baseline', false), row('stage-aware', true)];
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: hex(77), model: 'glm-4v-flash', runs: 1, arms: [...LONG_HORIZON_ARMS], rows,
    }));
    const script = resolve(import.meta.dirname, '..', 'bench', 'probe-autonomy-long-horizon-wizard-ab.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.rows, 2);
    assert.equal(report.boundaries.realScreen, true);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
    assert.equal(LONG_HORIZON_GOAL.includes('ALPHA'), true);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
