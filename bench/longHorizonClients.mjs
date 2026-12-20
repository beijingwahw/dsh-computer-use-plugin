// Separate browser profiles for model calibration and the concurrent editor.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter, once } from 'node:events';
import { createBrowserChoiceSession } from '../dist/autonomy/webBrowser.js';
import { isolatedBrowser, readyForm } from './longHorizonBrowser.mjs';
import { planInventory } from './longHorizonPlanner.mjs';

async function edit(plan, mode) {
  const saves = new EventEmitter();
  const app = isolatedBrowser(plan, mode, result => saves.emit('saved', result));
  const observed = [];
  let browser;
  try {
    const driver = await app.start();
    if (driver.expectedPageUrl === plan.driver?.expectedPageUrl || driver.endpoint === plan.driver?.endpoint)
      throw new Error('shared-browser');
    browser = await createBrowserChoiceSession(driver);
    const initial = await readyForm(browser, plan.documentId);
    if (plan.rows.some(row => initial.values[row.field] !== '')) throw new Error('unexpected-form');
    for (const row of plan.rows) {
      const result = once(saves, 'saved', { signal: AbortSignal.timeout(5000) });
      const [choice, [response]] = await Promise.all([
        browser.setChoice({ label: row.field, value: row.value }), result,
      ]);
      if (choice.name !== row.field || choice.value !== row.value || response.revision !== observed.length + 1)
        throw new Error('incorrect-edit-receipt');
      observed.push(response);
    }
    const form = await browser.observeForm();
    if (app.attempts() !== plan.rows.length || form.values.documentId !== plan.documentId ||
        plan.rows.some(row => form.values[row.field] !== row.value)) throw new Error('unverified-client');
    return observed;
  } finally {
    try { await browser?.close(); } finally { await app.stop(); }
  }
}

export async function learnOrder(rows) {
  const temp = mkdtempSync(join(tmpdir(), 'dsh-calibration-'));
  try {
    const documentId = randomBytes(16).toString('hex');
    const records = join(temp, 'accepted.jsonl');
    const examples = await edit({ temp, records, documentId, rows }, 'calibration');
    const accepted = rows.flatMap((row, i) => examples[i].ok
      ? [JSON.stringify({ documentId, ...row, revision: i + 1 }) + '\n'] : []);
    if (readFileSync(records, 'utf8') !== accepted.join('')) throw new Error('calibration-file-mismatch');
    return planInventory(rows, examples);
  } finally { rmSync(temp, { force: true, recursive: true, maxRetries: 4, retryDelay: 100 }); }
}

export async function concurrentEdit(plan) {
  const temp = join(plan.temp, 'correction');
  mkdirSync(temp, { mode: 0o700 });
  const row = plan.rows[2];
  const before = readFileSync(plan.records, 'utf8');
  const records = before.trim().split('\n').map(line => JSON.parse(line));
  if (records[2].field !== row.field || records[2].value !== row.value) throw new Error('unexpected-prior-value');
  await edit({ ...plan, temp, rows: [{ field: row.field, value: 'other' }] }, 'correction');
  records[2].value = 'other';
  if (readFileSync(plan.records, 'utf8') !== records.map(r => JSON.stringify(r) + '\n').join(''))
    throw new Error('incorrect-correction');
  return { independentBrowser: true, changedRow: 3, writes: 1, readbackVerified: true };
}
