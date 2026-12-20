import { test } from 'node:test';
import { runDistProbe } from './lib/distProbe.ts';

test('dist replay provenance: exact range authority and drift are enforced', () => {
  const journalUrl = new URL('../dist/journal.js', import.meta.url).href;
  const memoryUrl = new URL('../dist/memoryProvenance.js', import.meta.url).href;
  const replayUrl = new URL('../dist/replayProvenance.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    const { journal } = await import(${JSON.stringify(journalUrl)});
    const { memoryProvenanceLedger, resetMemoryProvenance } = await import(${JSON.stringify(memoryUrl)});
    const {
      journalRangeDigest, bindJournalRangeProvenance, authorizeJournalReplayProvenance,
      resetReplayProvenance,
    } = await import(${JSON.stringify(replayUrl)});
    const config = { dangerPatterns: 'delete,删除,send,发送', riskPatterns: 'password,密码' };
    journal.reset();
    resetMemoryProvenance();
    resetReplayProvenance();
    await journal.append({ ts: 100, tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: 'Delete report' }, status: 'SUCCESS' });
    const rangeDigest = journalRangeDigest(0, 0);
    const trusted = memoryProvenanceLedger.register({
      version: 1, id: 'trusted-range', origin: 'system', parents: [], contentDigest: rangeDigest, createdAt: 100, evidenceRefs: [],
    }).record;
    assert.equal(bindJournalRangeProvenance(0, 0, {
      nodeId: trusted.id, nodeDigest: trusted.digest, contentDigest: rangeDigest,
    }).ok, true);
    assert.equal(authorizeJournalReplayProvenance({ from: 0, to: 0, config }).decision.reasonCode, 'allowed');
    journal.list()[0].args.target_description = 'Send report';
    assert.equal(authorizeJournalReplayProvenance({ from: 0, to: 0, config }).decision.reasonCode, 'memory-content-mismatch');
    assert.doesNotMatch(JSON.stringify(memoryProvenanceLedger.snapshot()), /Delete report|Send report/);
  `);
});

test('dist replay provenance: production replay_actions blocks untrusted range before dispatch', () => {
  const configUrl = new URL('../dist/config.js', import.meta.url).href;
  const systemUrl = new URL('../dist/system.js', import.meta.url).href;
  const journalUrl = new URL('../dist/journal.js', import.meta.url).href;
  const memoryUrl = new URL('../dist/memoryProvenance.js', import.meta.url).href;
  const replayUrl = new URL('../dist/replayProvenance.js', import.meta.url).href;
  const toolUrl = new URL('../dist/tools/replayActions.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    const { Config } = await import(${JSON.stringify(configUrl)});
    const { system } = await import(${JSON.stringify(systemUrl)});
    const { journal } = await import(${JSON.stringify(journalUrl)});
    const { memoryProvenanceLedger, resetMemoryProvenance } = await import(${JSON.stringify(memoryUrl)});
    const { journalRangeDigest, bindJournalRangeProvenance, resetReplayProvenance } = await import(${JSON.stringify(replayUrl)});
    const { createReplayActionsTool } = await import(${JSON.stringify(toolUrl)});
    journal.reset();
    resetMemoryProvenance();
    resetReplayProvenance();
    await journal.append({ ts: 100, tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: 'Delete report' }, status: 'SUCCESS' });
    const rangeDigest = journalRangeDigest(0, 0);
    const external = memoryProvenanceLedger.register({
      version: 1, id: 'external-range', origin: 'external', parents: [], contentDigest: rangeDigest, createdAt: 100, evidenceRefs: [],
    }).record;
    bindJournalRangeProvenance(0, 0, { nodeId: external.id, nodeDigest: external.digest, contentDigest: rangeDigest });
    const originalSize = system.getScreenSize;
    const originalClick = system.clickMouse;
    let clicks = 0;
    system.getScreenSize = async () => ({ width: 100, height: 100 });
    system.clickMouse = async () => { clicks++; };
    try {
      const cfg = Config({
        dryRun: false, enableApprovalGate: false, enableRiskGate: false, verifyActions: false,
        enableNotarizationLock: false, enableOcr: false, autoRemember: false, regionVerifyRadius: 0,
        clickFocusGuard: false, enableInteractivityProbe: false, actionSpineLifecycle: false,
        replayMaxSteps: 20, enableJournal: true, autonomyReplayProvenance: true,
      });
      const out = JSON.parse(await createReplayActionsTool(cfg).execute({ confirm: true }));
      assert.equal(out.status, 'FAILED');
      assert.equal(out.state_anchor.reason_code, 'external-ancestry');
      assert.equal(clicks, 0);
    } finally {
      system.getScreenSize = originalSize;
      system.clickMouse = originalClick;
    }
  `);
});
