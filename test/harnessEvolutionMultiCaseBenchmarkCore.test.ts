import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HARNESS_EVOLUTION_MULTI_ARMS,
  HARNESS_EVOLUTION_MULTI_CASE_IDS,
  HARNESS_EVOLUTION_MULTI_FAMILY,
  assessHarnessEvolutionMultiCaseEvidence,
  harnessEvolutionMultiCaseEvidenceDigest,
  validateHarnessEvolutionMultiCaseRows,
  type HarnessEvolutionMultiCaseRow,
} from '../bench/harnessEvolutionMultiCaseBenchmarkCore.mjs';
import { getLongHorizonMultiCaseDefinition } from '../bench/longHorizonMultiCaseCore.mjs';

const hex = (value: number) => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);

function matrixRows(runs = 3, verdict: HarnessEvolutionMultiCaseRow['evaluationVerdict'] = 'fail'): HarnessEvolutionMultiCaseRow[] {
  const rows: HarnessEvolutionMultiCaseRow[] = [];
  for (let run = 1; run <= runs; run++) {
    for (const caseId of HARNESS_EVOLUTION_MULTI_CASE_IDS) {
      for (const arm of HARNESS_EVOLUTION_MULTI_ARMS) {
        rows.push({
          caseId,
          family: HARNESS_EVOLUTION_MULTI_FAMILY,
          split: getLongHorizonMultiCaseDefinition(caseId).split,
          run,
          arm,
          ok: arm === 'stage-aware',
          stepCount: 8,
          requestCount: 4,
          tokens: 888,
          finalState: arm === 'stage-aware' ? 'pass' : 'error',
          proposalDigest: hex(1),
          evaluationDigest: hex(2),
          evaluationVerdict: verdict,
          evaluationReasonCodes: verdict === 'pass' ? [] : ['cost-regression'],
          predictionsPass: true,
          heldOut: true,
          networkRequests: 0,
          secretSafe: true,
        });
      }
    }
  }
  return rows;
}

test('harness evolution multi-case core: complete matrix and digest are deterministic', () => {
  const rows = matrixRows();
  assert.equal(validateHarnessEvolutionMultiCaseRows(rows, 3), true);
  const digest = harnessEvolutionMultiCaseEvidenceDigest(rows, 3);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest, harnessEvolutionMultiCaseEvidenceDigest(matrixRows(), 3));
  const changed = structuredClone(rows);
  changed[0]!.tokens++;
  assert.notEqual(harnessEvolutionMultiCaseEvidenceDigest(changed, 3), digest);
});

test('harness evolution multi-case core: incomplete, duplicate, or outcome-laundered matrices fail closed', () => {
  const rows = matrixRows();
  assert.throws(() => validateHarnessEvolutionMultiCaseRows(rows.slice(1), 3), /incomplete/);
  const duplicate = structuredClone(rows);
  duplicate.push(duplicate[0]!);
  assert.throws(() => validateHarnessEvolutionMultiCaseRows(duplicate, 3), /incomplete/);
  const baselinePass = structuredClone(rows);
  const baseline = baselinePass.find(row => row.arm === 'baseline')!;
  baseline.ok = true;
  baseline.finalState = 'pass';
  assert.throws(() => validateHarnessEvolutionMultiCaseRows(baselinePass, 3), /baseline/);
  const candidateFail = structuredClone(rows);
  const candidate = candidateFail.find(row => row.arm === 'stage-aware')!;
  candidate.ok = false;
  candidate.finalState = 'fail';
  assert.throws(() => validateHarnessEvolutionMultiCaseRows(candidateFail, 3), /candidate/);
});

test('harness evolution multi-case core: identity, held-out, network, and secret boundaries fail closed', () => {
  const rows = matrixRows();
  const drift = structuredClone(rows);
  drift[1]!.evaluationDigest = hex(9);
  assert.throws(() => validateHarnessEvolutionMultiCaseRows(drift, 3), /identity drifted/);
  for (const mutate of [
    (row: HarnessEvolutionMultiCaseRow) => { row.heldOut = false; },
    (row: HarnessEvolutionMultiCaseRow) => { row.networkRequests = 1; },
    (row: HarnessEvolutionMultiCaseRow) => { row.secretSafe = false; },
  ]) {
    const changed = structuredClone(rows);
    mutate(changed[0]!);
    assert.throws(() => validateHarnessEvolutionMultiCaseRows(changed, 3));
  }
});

test('harness evolution multi-case core: evidence PASS never hides cost-regression promotion block', () => {
  const rows = matrixRows(3, 'fail');
  const assessment = assessHarnessEvolutionMultiCaseEvidence(rows, 3);
  assert.equal(assessment.status, 'PASS', 'replay evidence integrity is complete');
  assert.equal(assessment.promotionReady, false, 'cost-regression must block promotion');
  assert.deepEqual(assessment.evaluationReasonCodes, ['cost-regression']);
  assert.equal(assessment.heldOut, true);
  assert.equal(assessment.topLevelGoalComplete, false);
  const passing = assessHarnessEvolutionMultiCaseEvidence(matrixRows(3, 'pass'), 3);
  assert.equal(passing.promotionReady, true);
});
