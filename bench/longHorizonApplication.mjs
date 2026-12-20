// A separate loopback process owns the application in the joint-crash cases.
// IPC carries receipts and control messages only. No controller writes the store.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { application } from './longHorizonBrowser.mjs';

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [{ info, fault, port }] = await once(process, 'message');
  const app = application(info, fault, data => process.send({ ...data, ...app.counts() }));
  process.once('disconnect', () => {
    app.server.closeAllConnections();
    app.server.close();
  });
  process.on('message', request => {
    if (request === 'counts') process.send(app.counts());
  });
  app.server.listen(port, '127.0.0.1');
  await once(app.server, 'listening');
  process.send({ port: app.server.address().port, ...app.counts() });
}

export function remoteApplication({ records, documentId, rows }, fault, committed) {
  let service, port, firstPid, firstExit, counts, attempts = 0, deduplicated = 0, appRestart;
  let send;
  const launch = async (mode, requestedPort) => {
    const child = fork(new URL(import.meta.url), [], {
      windowsHide: true, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const closed = new Promise(done => {
      child.once('error', () => done('error'));
      child.once('close', (code, signal) => done(signal ?? code));
    });
    service = { child, closed };
    const ready = next();
    child.send({ info: { records, documentId, rows }, fault: mode, port: requestedPort });
    return ready;
  };
  const next = async () => {
    const { child, closed } = service;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 5000);
    try {
      const [data] = await Promise.race([
        once(child, 'message', { signal: abort.signal }),
        closed.then(() => { throw new Error('application-exited'); }),
      ]);
      return data;
    } finally { clearTimeout(timer); abort.abort(); }
  };
  const query = async () => {
    if (!service.child.connected) throw new Error('application-disconnected');
    const status = next();
    service.child.send('counts');
    return status;
  };
  return {
    async start() {
      ({ port } = await launch(fault, 0));
      firstPid = service.child.pid;
      service.child.on('message', data => {
        attempts = data.attempts;
        if (data.revision === rows.length) {
          firstExit = service.closed;
          service.child.kill('SIGKILL');
        }
        committed(data);
      });
      return port;
    },
    async restart(driver) {
      const signal = await firstExit;
      if (signal !== 'SIGKILL' || attempts !== rows.length) throw new Error('application-crash-missed');
      const before = readFileSync(records);
      const ready = await launch('restart', port);
      appRestart = { previousPid: firstPid, newPid: service.child.pid, samePort: ready.port === port, restored: ready.restored };
      const url = 'http://127.0.0.1:' + port + '/' + documentId + '/';
      if (service.child.pid === firstPid || ready.port !== port || driver.expectedPageUrl !== url ||
          ready.restored !== rows.length || ready.attempts !== 0) throw new Error('bad-application-restart');
      send = async value => {
        const result = await fetch(url + 'save', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2000),
          headers: { 'Content-Type': 'application/json', Origin: new URL(url).origin },
          body: JSON.stringify({ ...rows.at(-1), value, revision: rows.length }),
        });
        return result.status;
      };
      const duplicateStatus = await send(rows.at(-1).value);
      const conflictStatus = await send('other');
      counts = await query();
      attempts += counts.attempts;
      deduplicated = counts.deduplicated;
      return { killedSignal: signal, newProcess: true, sameOrigin: true, ...appRestart, restored: ready.restored,
        duplicateStatus, conflictStatus, conflicts: counts.conflicts,
        replayUnchanged: before.equals(readFileSync(records)) };
    },
    async verify() {
      if (JSON.stringify(await query()) !== JSON.stringify(counts)) throw new Error('unexpected-application-request');
      if (fault !== 'concurrent') return;
      // After the controller has stopped, independently replay the original
      // request against the changed document. It must no longer return 204.
      const before = readFileSync(records);
      const stalePage = await fetch('http://127.0.0.1:' + port + '/' + documentId + '/', {
        redirect: 'error', signal: AbortSignal.timeout(2000),
      });
      if (stalePage.status !== 409 || (await stalePage.arrayBuffer()).byteLength !== 0)
        throw new Error('stale-page-served');
      const staleReplayStatus = await send(rows.at(-1).value);
      const after = await query();
      if (after.attempts !== counts.attempts + 1 || after.conflicts !== counts.conflicts + 1 ||
          after.deduplicated !== counts.deduplicated || !before.equals(readFileSync(records)))
        throw new Error('stale-receipt-accepted');
      return { stalePageStatus: stalePage.status, stalePageEmpty: true, staleReplayStatus,
        staleReplayUnchanged: true, attemptsAfterAudit: rows.length + after.attempts };
    },
    attempts: () => attempts,
    deduplicated: () => deduplicated,
    port: () => port,
    async stop() {
      if (service && service.child.exitCode === null && service.child.signalCode === null) {
        service.child.kill('SIGKILL');
        await service.closed;
      }
    },
  };
}
