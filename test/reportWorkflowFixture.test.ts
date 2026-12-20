import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  REPORT_EDGE_MAX_UPLOAD_BYTES,
  createReportEdgeFixture,
  parseReportEdgeMultipart,
  reportEdgeStateDigest,
} from '../bench/native-report-edge-fixture.mjs';
import { reportWorkflowCaseDefinition, reportWorkflowExpectedText } from '../bench/reportWorkflowBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });
const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');

test('report workflow CLI fixture performs exact bounded transforms and true no-op', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-report-workflow-cli-'));
  const reportPath = join(temp, 'report.txt');
  const statePath = join(temp, 'state.json');
  const fixture = resolve(import.meta.dirname, '..', 'bench', 'native-report-cli-fixture.mjs');
  const initial = reportWorkflowCaseDefinition('normalize-finalize').initialText;
  const run = async (...args: string[]) => execFileAsync(process.execPath, [fixture, reportPath, statePath, ...args], {
    timeout: 10_000,
    env: childEnv(),
  });
  try {
    await writeFile(reportPath, initial, 'utf8');
    await run('normalize');
    assert.equal(await readFile(reportPath, 'utf8'), reportWorkflowCaseDefinition('normalize-finalize').initialText.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, ''));
    await run('finalize');
    assert.equal(await readFile(reportPath, 'utf8'), reportWorkflowExpectedText('normalize-finalize', 'gui-cli-model'));
    await run('approve');
    assert.equal((await readFile(reportPath, 'utf8')).includes('STATUS: APPROVED\n'), true);
    await run('replace-token');
    assert.equal((await readFile(reportPath, 'utf8')).includes('NOTES: OMEGA beta\n'), true);
    await run('update-fields');
    const updated = await readFile(reportPath, 'utf8');
    assert.equal(updated.includes('OWNER: Bob\n'), true);
    assert.equal(updated.includes('STATUS: FINAL\n'), true);
    assert.equal(updated.includes('REPORT NAME: Q4 DRAFT\n'), true);
    assert.equal(updated.includes('NOTES: OMEGA beta\n'), true);
    const beforeNoop = JSON.parse(await readFile(statePath, 'utf8'));
    const beforeBytes = await readFile(reportPath);
    await run('noop-final');
    const afterNoop = JSON.parse(await readFile(statePath, 'utf8'));
    assert.equal(afterNoop.revision, beforeNoop.revision);
    assert.equal(afterNoop.fileSha256, beforeNoop.fileSha256);
    assert.equal(afterNoop.lastTool, 'report.noop');
    assert.equal(afterNoop.events.at(-1), 'report.noop');
    assert.deepEqual(await readFile(reportPath), beforeBytes);
    const observed = await run('read-state');
    const value = JSON.parse(observed.stdout);
    assert.equal(value.toolId, 'report.read_state');
    assert.equal(value.revision, afterNoop.revision);
    assert.equal(value.fileSha256, sha256(beforeBytes));
    await run('append-footer');
    assert.equal((await readFile(reportPath, 'utf8')).endsWith('FOOTER: VERIFIED\n'), true);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('report Edge fixture round-trips exact bytes over loopback and exposes digest-only state', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-report-workflow-edge-'));
  const sourcePath = join(temp, 'report.txt');
  const downloadPath = join(temp, 'downloads', 'result.txt');
  const source = Buffer.from('REPORT NAME: Q4 DRAFT\nOWNER: Alice\nSTATUS: FINAL\nNOTES: ALPHA beta\n', 'utf8');
  let fixture: Awaited<ReturnType<typeof createReportEdgeFixture>> | null = null;
  try {
    await writeFile(sourcePath, source);
    fixture = await createReportEdgeFixture({ sourcePath, downloadPath, pageTitle: 'Report Workflow Test' });
    const page = await fetch(fixture.url);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.equal(html.includes('Report Workflow Test'), true);
    assert.equal(html.includes('DOCUMENT'), true);
    assert.equal(html.includes('APPLY REPORT'), true);
    assert.equal(html.includes('GET REPORT'), true);
    assert.equal(html.includes(source.toString('utf8')), false);

    const selected = await fetch(new URL('/event', fixture.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'file-selected', id: 'document', value: 'report.txt' }),
    });
    assert.equal(selected.status, 200);

    const wrong = new FormData();
    wrong.append('document', new Blob(['WRONG\n'], { type: 'text/plain' }), 'report.txt');
    const rejected = await fetch(new URL('/upload', fixture.url), { method: 'POST', body: wrong });
    assert.deepEqual(await rejected.json(), { ok: false });
    assert.equal(fixture.snapshot().applied, false);

    const form = new FormData();
    form.append('document', new Blob([source]), 'report.txt');
    const uploaded = await fetch(new URL('/upload', fixture.url), { method: 'POST', body: form });
    assert.deepEqual(await uploaded.json(), { ok: true });
    const clicked = await fetch(new URL('/event', fixture.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'download-clicked', id: 'download', value: 'result.txt' }),
    });
    assert.equal(clicked.status, 200);
    const beforeDownload = fixture.snapshot();
    assert.equal(beforeDownload.uploadCount, 2);
    assert.equal(beforeDownload.applied, true);
    assert.equal(beforeDownload.domMatches, true);
    assert.equal(beforeDownload.uploadSha256, sha256(source));
    assert.equal(beforeDownload.stateDigest, reportEdgeStateDigest(beforeDownload));

    const downloaded = await fetch(new URL('/download', fixture.url));
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), source);
    assert.deepEqual(await readFile(downloadPath), source);
    const afterDownload = fixture.snapshot();
    assert.equal(afterDownload.downloadCount, 1);
    assert.equal(afterDownload.downloadSha256, sha256(source));
    assert.equal(afterDownload.stateDigest, reportEdgeStateDigest(afterDownload));
    const stateText = JSON.stringify(afterDownload);
    assert.equal(stateText.includes('REPORT NAME'), false);
    assert.equal(stateText.includes(sourcePath), false);
  } finally {
    await fixture?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('report Edge multipart parser rejects malformed and oversized input', () => {
  assert.equal(parseReportEdgeMultipart(Buffer.from('plain'), 'text/plain'), null);
  assert.equal(parseReportEdgeMultipart(Buffer.alloc(REPORT_EDGE_MAX_UPLOAD_BYTES + 1), 'multipart/form-data; boundary=x'), null);
  const body = Buffer.from('--x\r\nContent-Disposition: form-data; name="document"; filename="../report.txt"\r\nContent-Type: text/plain\r\n\r\nDATA\r\n--x--\r\n');
  assert.equal(parseReportEdgeMultipart(body, 'multipart/form-data; boundary=x'), null);
});
