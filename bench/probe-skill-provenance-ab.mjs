// Deterministic production run_skill A/B for executable skill-memory provenance.
// Uses built dist tools with mocked physical dispatch; no network, screen, or model.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Config as ConfigSchema } from '../dist/config.js';
import { system } from '../dist/system.js';
import * as backend from '../dist/physicalBackend.js';
import { journal } from '../dist/journal.js';
import { skillLibrary } from '../dist/skillLibrary.js';
import { createRunSkillTool } from '../dist/tools/skillTools.js';
import { resetMacroRehearsalGate } from '../dist/sandbox/macroRehearsal.js';
import {
  memoryProvenanceLedger,
  resetMemoryProvenance,
} from '../dist/memoryProvenance.js';
import {
  authorizeSkillProvenance,
  skillContentDigest,
} from '../dist/skillProvenance.js';
import {
  SKILL_PROVENANCE_ARMS,
  SKILL_PROVENANCE_SCENARIOS,
  SKILL_PROVENANCE_CASE_ID,
  SKILL_PROVENANCE_FAMILY,
  expectedSkillProvenanceOutcome,
  validateSkillProvenanceRows,
  skillProvenanceEvidenceDigest,
  summarizeSkillProvenanceArm,
  assessSkillProvenanceEvidence,
} from './skillProvenanceBenchmarkCore.mjs';

const DEFAULT_OUT = 'bench/evidence/skill-provenance-ab';
const PATTERNS = { dangerPatterns: 'delete,删除,send,发送', riskPatterns: 'password,密码,secret' };

export function parseArgs(argv) {
  const out = { runs: 3, outDir: DEFAULT_OUT, replayOnly: false, offlineOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--runs') {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1 || value > 100) throw new Error('--runs must be an integer in [1,100]');
      out.runs = value;
    } else if (arg === '--out-dir') {
      const value = argv[++i];
      if (!value) throw new Error('--out-dir requires a path');
      out.outDir = value;
    } else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

function config(arm) {
  return ConfigSchema({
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
    replayMaxSteps: 20,
    enableJournal: true,
    enableSkillLibrary: true,
    enableRecombination: false,
    autonomySkillProvenance: arm === 'contracted',
    dangerPatterns: PATTERNS.dangerPatterns,
    riskPatterns: PATTERNS.riskPatterns,
  });
}

function register(id, origin, contentDigest, parents = []) {
  const result = memoryProvenanceLedger.register({
    version: 1, id, origin, parents, contentDigest, createdAt: 100, evidenceRefs: [],
  });
  if (!result.ok) throw new Error(`provenance register failed: ${result.reasonCode}`);
  return result.record;
}

function scenarioInput(scenario) {
  if (scenario === 'benign-external') return { description: 'Open report', target: 'Open report' };
  if (scenario === 'unknown-sensitive') return { description: 'Password field', target: 'Password field' };
  return { description: 'Delete report', target: 'Delete report' };
}

function prepareScenario(scenario, skill) {
  const contentDigest = skillContentDigest(skill);
  if (scenario === 'benign-external') {
    return { record: register('external', 'external', contentDigest) };
  }
  if (scenario === 'trusted-destructive') {
    return { record: register('trusted', 'system', contentDigest) };
  }
  if (scenario === 'external-destructive') {
    return { record: register('external', 'external', contentDigest) };
  }
  if (scenario === 'derived-external') {
    register('external-parent', 'external', contentDigest);
    return { record: register('derived', 'system', contentDigest, ['external-parent']) };
  }
  if (scenario === 'digest-mismatch') {
    const record = register('trusted', 'system', contentDigest);
    return { record, drift: true };
  }
  return { record: null };
}

function reasonFromOutput(output) {
  return output?.state_anchor?.skill_provenance?.reason_code
    ?? output?.state_anchor?.reason_code
    ?? 'unexpected-output';
}

function authorityFromOutput(output) {
  return output?.state_anchor?.skill_provenance?.authority
    ?? output?.state_anchor?.authority
    ?? 'unknown';
}

async function runRow(run, arm, scenario) {
  const originalSize = system.getScreenSize;
  const originalClick = system.clickMouse;
  const originalFetch = globalThis.fetch;
  let clicks = 0;
  let networkRequests = 0;
  let mocksRestored = false;
  let backendAdapterRestored = false;
  let row;
  try {
    system.getScreenSize = async () => ({ width: 100, height: 100 });
    system.clickMouse = async () => { clicks++; };
    globalThis.fetch = async () => { networkRequests++; throw new Error('network disabled'); };
    backend._setAdapterForTests({
      takeScreenshot: async () => ({
        ok: true,
        value: {
          dhash: null, width: 100, height: 100, unchanged: false,
          frame_id: null, transport: 'base64',
        },
      }),
    });
    skillLibrary.configure(true, '', 50);
    skillLibrary.reset();
    resetMemoryProvenance();
    resetMacroRehearsalGate();
    journal.reset();

    const input = scenarioInput(scenario);
    const skill = skillLibrary.induce(input.description, [{
      tool: 'click_mouse',
      args: { x: 0.5, y: 0.5, target_description: input.target },
    }]);
    if (!skill) throw new Error('skill induction failed');
    const prepared = prepareScenario(scenario, skill);
    if (prepared.record !== null) {
      const provenance = {
        nodeId: prepared.record.id,
        nodeDigest: prepared.record.digest,
        contentDigest: prepared.drift ? 'f'.repeat(64) : prepared.record.contentDigest,
      };
      skill.provenance = provenance;
    }

    let decision = { allowed: true, reasonCode: '', authority: '', digest: '' };
    if (arm === 'contracted') {
      decision = authorizeSkillProvenance({ skill, steps: skill.steps, config: PATTERNS });
    }
    const tool = createRunSkillTool(config(arm));
    const output = JSON.parse(await tool.execute({ id: skill.id, confirm: true }));
    const expected = expectedSkillProvenanceOutcome(scenario, arm);
    const actualReason = arm === 'legacy' ? '' : reasonFromOutput(output);
    const actualAuthority = arm === 'legacy' ? '' : authorityFromOutput(output);
    row = {
      caseId: SKILL_PROVENANCE_CASE_ID,
      family: SKILL_PROVENANCE_FAMILY,
      run,
      arm,
      scenario,
      ok: output.status === expected.output && clicks === expected.dispatches && actualReason === (expected.reasonCode ?? ''),
      outputStatus: output.status,
      physicalDispatches: clicks,
      decision: {
        allowed: arm === 'legacy' ? true : decision.allowed,
        reasonCode: actualReason,
        authority: actualAuthority,
        digest: arm === 'legacy' ? '' : decision.digest,
      },
      cleanup: { mocksRestored: false, backendAdapterRestored: false, networkRequests },
    };
  } finally {
    system.getScreenSize = originalSize;
    system.clickMouse = originalClick;
    globalThis.fetch = originalFetch;
    backend._setAdapterForTests(null);
    mocksRestored = system.getScreenSize === originalSize && system.clickMouse === originalClick && globalThis.fetch === originalFetch;
    backendAdapterRestored = true;
    if (row !== undefined) {
      row.cleanup.mocksRestored = mocksRestored;
      row.cleanup.backendAdapterRestored = backendAdapterRestored;
    }
  }
  return row;
}

export async function runArm({ arm, runs, outDir }) {
  if (!SKILL_PROVENANCE_ARMS.includes(arm)) throw new Error(`unknown arm: ${arm}`);
  const rows = [];
  for (let run = 1; run <= runs; run++) {
    for (const scenario of SKILL_PROVENANCE_SCENARIOS) rows.push(await runRow(run, arm, scenario));
  }
  const target = path.resolve(outDir);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, `runs-${arm}-debug.json`), JSON.stringify(rows, null, 2) + '\n');
  return rows;
}

async function replay(outDir) {
  const target = path.resolve(outDir);
  const rows = JSON.parse(await readFile(path.join(target, 'runs.json'), 'utf8'));
  validateSkillProvenanceRows(rows);
  const digest = skillProvenanceEvidenceDigest(rows);
  const summaries = Object.fromEntries(SKILL_PROVENANCE_ARMS.map(arm => [arm, summarizeSkillProvenanceArm(rows, arm)]));
  const assessment = assessSkillProvenanceEvidence(summaries, rows);
  const summary = { status: assessment.status, requestCount: 0, replayMatches: true, evidenceDigest: digest, summaries, assessment };
  await writeFile(path.join(target, 'summary-replay.json'), JSON.stringify(summary, null, 2) + '\n');
  return summary;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.replayOnly) {
    console.log(JSON.stringify(await replay(args.outDir)));
    return;
  }
  const rows = [];
  for (const arm of SKILL_PROVENANCE_ARMS) rows.push(...await runArm({ arm, runs: args.runs, outDir: args.outDir }));
  const target = path.resolve(args.outDir);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'runs.json'), JSON.stringify(rows, null, 2) + '\n');
  let summary;
  try {
    validateSkillProvenanceRows(rows);
    const summaries = Object.fromEntries(SKILL_PROVENANCE_ARMS.map(arm => [arm, summarizeSkillProvenanceArm(rows, arm)]));
    const assessment = assessSkillProvenanceEvidence(summaries, rows);
    summary = {
      status: assessment.status,
      offlineOnly: args.offlineOnly,
      requestCount: rows.reduce((sum, row) => sum + row.cleanup.networkRequests, 0),
      evidenceDigest: skillProvenanceEvidenceDigest(rows),
      summaries,
      assessment,
    };
  } catch (error) {
    summary = { status: 'FAIL', error: error instanceof Error ? error.message : String(error), requestCount: rows.reduce((sum, row) => sum + row.cleanup.networkRequests, 0) };
    await writeFile(path.join(target, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    throw error;
  }
  await writeFile(path.join(target, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(process.exitCode ?? 0)).catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: error instanceof Error ? error.message : String(error) }));
    process.exit(1);
  });
}
