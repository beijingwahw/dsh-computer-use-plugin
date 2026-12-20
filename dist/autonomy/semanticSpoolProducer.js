import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, unlinkSync, writeSync, } from 'node:fs';
import { join } from 'node:path';
import { createSemanticEnvelope, semanticDedupKey } from './semanticEnvelope.js';
const MAX_ENVELOPE_BYTES = 65536;
function readExisting(path) {
    let fd;
    try {
        fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    }
    catch {
        throw new Error('semantic spool envelope could not be read');
    }
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > MAX_ENVELOPE_BYTES)
            throw new Error('semantic spool envelope shape is invalid');
        const buffer = Buffer.allocUnsafe(MAX_ENVELOPE_BYTES + 1);
        let size = 0;
        while (size < buffer.length) {
            const read = readSync(fd, buffer, size, buffer.length - size, size);
            if (read === 0)
                break;
            size += read;
        }
        if (size > MAX_ENVELOPE_BYTES)
            throw new Error('semantic spool envelope shape is invalid');
        return buffer.subarray(0, size).toString('utf8');
    }
    finally {
        closeSync(fd);
    }
}
export function semanticSpoolEnvelopeName(dedupKey) {
    const hash = createHash('sha256').update(dedupKey).digest('hex');
    return `${hash}.json`;
}
export function semanticSpoolPath(directory, update, pilotId) {
    return join(directory, semanticSpoolEnvelopeName(semanticDedupKey(update, pilotId)));
}
export function createSemanticSpoolProducer(options) {
    const directory = typeof options.directory === 'string' ? options.directory.trim() : '';
    if (directory === '')
        throw new Error('semantic spool directory is required');
    return {
        produce(update, secret, pilotId) {
            const envelope = createSemanticEnvelope(update, secret, pilotId);
            const body = JSON.stringify(envelope);
            const chunk = Buffer.from(body, 'utf8');
            if (chunk.length > MAX_ENVELOPE_BYTES)
                throw new Error('semantic spool envelope exceeds the byte limit');
            try {
                mkdirSync(directory, { recursive: true, mode: 0o700 });
            }
            catch {
                throw new Error('semantic spool directory could not be created');
            }
            const stat = lstatSync(directory);
            if (!stat.isDirectory())
                throw new Error('semantic spool directory is invalid');
            const envelopeName = semanticSpoolEnvelopeName(semanticDedupKey(envelope.update, envelope.pilotId));
            const finalPath = join(directory, envelopeName);
            const tempPath = join(directory, `.${envelopeName.slice(0, -5)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
            let fd;
            try {
                fd = openSync(tempPath, 'wx', 0o600);
                let offset = 0;
                while (offset < chunk.length) {
                    const written = writeSync(fd, chunk, offset, chunk.length - offset, offset);
                    if (written <= 0)
                        throw new Error('short semantic spool envelope write');
                    offset += written;
                }
                fsyncSync(fd);
                closeSync(fd);
                fd = undefined;
                try {
                    linkSync(tempPath, finalPath);
                }
                catch (error) {
                    if (error?.code !== 'EEXIST')
                        throw error;
                    if (readExisting(finalPath) !== body)
                        throw new Error('semantic spool envelope identity mismatch');
                }
            }
            catch (error) {
                if (error instanceof Error && error.message === 'semantic spool envelope identity mismatch')
                    throw error;
                throw new Error('semantic spool envelope could not be persisted');
            }
            finally {
                if (fd !== undefined) {
                    try {
                        closeSync(fd);
                    }
                    catch { /* preserve the persistence failure */ }
                }
                try {
                    unlinkSync(tempPath);
                }
                catch { /* absent after successful link or failed creation */ }
            }
            return finalPath;
        },
    };
}
