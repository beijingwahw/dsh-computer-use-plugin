/** Use a dedicated, already opened host database. Never accept a database
 * path from the tool. No runtime dependency on node:sqlite at plugin load.
 * Requires DatabaseSync with location() and isTransaction (Node 24). */
export function createSqliteDispatchWitness(db, readOnly = false) {
    const fail = () => { throw new Error('Persistent dispatch witness unavailable'); };
    const check = (signal) => {
        signal?.throwIfAborted();
        if (db.isTransaction !== false || !db.location('main'))
            fail();
        const mode = db.prepare('PRAGMA main.journal_mode').get()?.journal_mode;
        const sync = db.prepare('PRAGMA main.synchronous').get()?.synchronous;
        if (!['wal', 'delete', 'truncate', 'persist'].includes(String(mode)) || sync !== 2 && sync !== 3)
            fail();
    };
    check();
    if (!readOnly)
        db.exec(`CREATE TABLE IF NOT EXISTS main.dsh_browser_dispatch_v1(
    id TEXT PRIMARY KEY NOT NULL, mark TEXT NOT NULL, reference TEXT NOT NULL
  ) STRICT`);
    const get = db.prepare('SELECT mark,reference FROM main.dsh_browser_dispatch_v1 WHERE id=?');
    const insert = db.prepare('INSERT INTO main.dsh_browser_dispatch_v1(id,mark,reference) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING');
    const opaque = (v) => { if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v))
        fail(); };
    const valid = (ref) => { if (typeof ref !== 'string' || !/^bd[45]\.\d{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/.test(ref))
        fail(); };
    const lookup = async (id, signal) => {
        check(signal);
        opaque(id);
        const row = get.get(id);
        if (!row)
            return null;
        const { mark, reference } = row;
        if (typeof mark !== 'string' || typeof reference !== 'string')
            return fail();
        opaque(mark);
        valid(reference);
        return { mark, reference };
    };
    return {
        dispatch: {
            lookup,
            async replace(prior, id, mark, reference, signal) {
                if (readOnly)
                    return fail();
                check(signal);
                for (const value of [prior.id, prior.mark, prior.retired, id, mark])
                    opaque(value);
                valid(reference);
                valid(prior.reference);
                if (prior.id === id || prior.mark === prior.retired)
                    return false;
                db.exec('BEGIN IMMEDIATE');
                try {
                    signal.throwIfAborted();
                    const changed = db.prepare('UPDATE main.dsh_browser_dispatch_v1 SET mark=? WHERE id=? AND mark=? AND reference=?')
                        .run(prior.retired, prior.id, prior.mark, prior.reference).changes;
                    if (changed !== 1 || insert.run(id, mark, reference).changes !== 1)
                        return false;
                    signal.throwIfAborted();
                    db.exec('COMMIT');
                    return true;
                }
                finally {
                    if (db.isTransaction)
                        db.exec('ROLLBACK');
                }
            },
            async claim(id, mark, reference, signal) {
                if (readOnly)
                    return fail();
                check(signal);
                opaque(id);
                opaque(mark);
                valid(reference);
                return insert.run(id, mark, reference).changes === 1;
            },
        },
        async exists(id, signal) { return !!await lookup(id, signal); },
        async compareAndSet(id, allowed, next, signal) {
            if (readOnly)
                return fail();
            check(signal);
            opaque(id);
            opaque(next);
            // The dispatch row must predate every application observation.
            if (!allowed || !allowed.length || allowed.length > 6)
                return false;
            allowed.forEach(opaque);
            const slots = allowed.map(() => '?').join(',');
            return db.prepare('UPDATE main.dsh_browser_dispatch_v1 SET mark=? WHERE id=? AND mark IN (' + slots + ')')
                .run(next, id, ...allowed).changes === 1;
        },
    };
}
