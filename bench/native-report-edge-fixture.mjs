// Loopback-only Edge fixture for the real Notepad -> Edge -> Notepad report
// workflow. It keeps raw bytes in memory/host files and exposes digest-only
// state to the evaluator. No external network, credentials or user profile.
import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, resolve } from 'node:path';

export const REPORT_EDGE_MAX_UPLOAD_BYTES = 1_048_576;
export const REPORT_EDGE_MAX_EVENT_BYTES = 65_536;

const sha256 = value => createHash('sha256').update(value).digest('hex');
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
};

export function reportEdgeStateDigest(state) {
  const { stateDigest, ...body } = state;
  void stateDigest;
  return sha256(JSON.stringify(canonical(body)));
}

export function parseReportEdgeMultipart(body, contentType) {
  if (!Buffer.isBuffer(body) || body.length > REPORT_EDGE_MAX_UPLOAD_BYTES || typeof contentType !== 'string') return null;
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (match?.[1] ?? match?.[2] ?? '').trim();
  if (!boundary || boundary.length > 200) return null;
  const marker = Buffer.from(`--${boundary}`);
  const parts = [];
  let start = body.indexOf(marker);
  while (start >= 0) {
    const next = body.indexOf(marker, start + marker.length);
    if (next < 0) break;
    let part = body.subarray(start + marker.length, next);
    if (part.subarray(0, 2).toString() === '\r\n') part = part.subarray(2);
    if (part.subarray(-2).toString() === '\r\n') part = part.subarray(0, part.length - 2);
    parts.push(part);
    start = next;
  }
  const filePart = parts.find(part => /content-disposition:\s*form-data;[^\r\n]*\bfilename=/i.test(
    part.subarray(0, Math.min(part.length, 1_024)).toString('latin1'),
  ));
  if (!filePart) return null;
  const headerEnd = filePart.indexOf('\r\n\r\n');
  if (headerEnd < 0) return null;
  const headers = filePart.subarray(0, headerEnd).toString('latin1');
  const fileName = /filename="([^"]*)"/i.exec(headers)?.[1] ?? '';
  if (!fileName || fileName.length > 255 || /[\\/\r\n]/.test(fileName)) return null;
  return { fileName, bytes: filePart.subarray(headerEnd + 4) };
}

function writeAtomic(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(temp, 'w');
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  const deadline = Date.now() + 2_000;
  while (true) {
    try {
      renameSync(temp, path);
      return;
    } catch (error) {
      if (!['EACCES', 'EPERM', 'EBUSY'].includes(error?.code) || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

function readBounded(req, limit) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let length = 0;
    req.on('data', chunk => {
      length += chunk.length;
      if (length > limit) {
        reject(new Error('request body too large'));
        req.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function pageHtml(title) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:18px Segoe UI;margin:40px}label{display:block;margin:14px 0}input{font:18px Segoe UI;margin-left:12px}button{padding:10px 24px;font:18px Segoe UI;margin-top:20px}#status{white-space:pre-line;margin-top:18px;font-weight:600}</style></head><body><article hidden><h1>Report roundtrip</h1><ol><li>上传 <label for="tutorial-document">DOCUMENT</label> {{document}}<input id="tutorial-document" name="document" type="file" aria-required="true"></li><li>点击 <span data-target="APPLY REPORT">APPLY REPORT</span>。</li><li>点击 <span data-target="GET REPORT">GET REPORT</span>。</li></ol></article><main><h1>Report Roundtrip</h1><form id="upload-form"><label for="document">DOCUMENT</label><input id="document" name="document" type="file" aria-required="true"><button id="apply" type="submit">APPLY REPORT</button></form><button id="download" type="button">GET REPORT</button><div id="status"><div id="upload-status"></div><div id="document-status"></div><div id="apply-status"></div><div id="download-status"></div></div></main><script>const report=(event,id,value)=>fetch('/event',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({event,id,value})});const input=document.getElementById('document');input.addEventListener('change',()=>{const file=input.files&&input.files[0];if(!file)return;document.getElementById('upload-status').textContent='SELECT '+file.name;document.getElementById('document-status').textContent='DOCUMENT';report('file-selected','document',file.name)});document.getElementById('upload-form').addEventListener('submit',async event=>{event.preventDefault();const response=await fetch('/upload',{method:'POST',body:new FormData(event.currentTarget)});const result=await response.json();if(result.ok)document.getElementById('apply-status').textContent='CLICK APPLY REPORT'});document.getElementById('download').addEventListener('click',()=>{const anchor=document.createElement('a');anchor.href='/download';anchor.download='result.txt';document.body.appendChild(anchor);anchor.click();anchor.remove();document.getElementById('download-status').textContent='CLICK GET REPORT';report('download-clicked','download','result.txt')});</script></body></html>`;
}

export async function createReportEdgeFixture({ sourcePath, downloadPath, pageTitle = `Edge Report Workflow ${process.pid}` } = {}) {
  if (typeof sourcePath !== 'string' || sourcePath.trim() === '' || typeof downloadPath !== 'string' || downloadPath.trim() === ''
      || typeof pageTitle !== 'string' || pageTitle.trim() === '' || pageTitle.length > 128 || /[\r\n]/.test(pageTitle)) {
    throw new TypeError('invalid report Edge fixture options');
  }
  const source = resolve(sourcePath);
  const download = resolve(downloadPath);
  const sourceName = basename(source);
  let selectedName = '';
  let downloadClicked = false;
  let uploadedBytes = null;
  const state = {
    uploadCount: 0,
    downloadCount: 0,
    uploadSha256: null,
    downloadSha256: null,
    applied: false,
    domMatches: false,
    events: [],
  };
  const snapshot = () => {
    const body = {
      uploadCount: state.uploadCount,
      downloadCount: state.downloadCount,
      uploadSha256: state.uploadSha256,
      downloadSha256: state.downloadSha256,
      applied: state.applied,
      domMatches: state.domMatches,
    };
    return { ...body, stateDigest: reportEdgeStateDigest(body) };
  };
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (url.pathname === '/' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(pageHtml(pageTitle));
        return;
      }
      if (url.pathname === '/state' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(snapshot()));
        return;
      }
      if (url.pathname === '/event' && req.method === 'POST') {
        const body = await readBounded(req, REPORT_EDGE_MAX_EVENT_BYTES);
        const value = JSON.parse(body.toString('utf8'));
        if (value?.event === 'file-selected' && value?.id === 'document' && typeof value.value === 'string' && value.value.length <= 255) {
          selectedName = value.value;
          state.events.push('file-selected');
        } else if (value?.event === 'download-clicked' && value?.id === 'download' && value.value === 'result.txt') {
          downloadClicked = true;
          state.events.push('download-clicked');
        } else {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        state.domMatches = selectedName === sourceName && state.applied === true && downloadClicked === true;
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (url.pathname === '/upload' && req.method === 'POST') {
        const body = await readBounded(req, REPORT_EDGE_MAX_UPLOAD_BYTES);
        const parsed = parseReportEdgeMultipart(body, String(req.headers['content-type'] ?? ''));
        if (!parsed) throw new Error('multipart file missing');
        const sourceBytes = readFileSync(source);
        const uploadSha256 = sha256(parsed.bytes);
        state.uploadCount += 1;
        state.uploadSha256 = uploadSha256;
        const exact = parsed.fileName === sourceName && parsed.bytes.equals(sourceBytes);
        if (exact) {
          uploadedBytes = parsed.bytes;
          state.applied = true;
          state.events.push('upload');
          state.events.push('apply');
        }
        state.domMatches = selectedName === sourceName && state.applied === true && downloadClicked === true;
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: exact }));
        return;
      }
      if (url.pathname === '/download' && req.method === 'GET') {
        if (state.applied !== true || uploadedBytes === null) {
          res.writeHead(409, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        state.downloadCount += 1;
        state.downloadSha256 = sha256(uploadedBytes);
        state.events.push('download');
        writeAtomic(download, uploadedBytes);
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'content-disposition': 'attachment; filename="result.txt"',
          'cache-control': 'no-store',
        });
        res.end(uploadedBytes);
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false }));
    })().catch(() => {
      if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false }));
    });
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('report Edge fixture did not bind loopback');
  return {
    url: `http://127.0.0.1:${address.port}/`,
    pageTitle,
    snapshot,
    async close() {
      await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
    },
  };
}
