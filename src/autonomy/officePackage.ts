import { crc32, inflateRawSync } from 'node:zlib';

const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_SELECTED_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 4096;

interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  checksum: number;
  compressedSize: number;
  size: number;
  offset: number;
}

export interface OfficeArchive {
  data: Buffer;
  entries: Map<string, ZipEntry>;
}

function fail(message: string): never {
  throw new Error(message);
}

export function canonicalPart(name: string): string {
  if (name.length === 0 || name.length > 1024 || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    fail('Office part must be a bounded relative package path');
  }
  const parts = name.split('/');
  if (parts.some(part => part === '' || part === '.' || part === '..')) fail('Office part contains an unsafe path segment');
  return name;
}

export function parseArchive(data: Buffer): OfficeArchive {
  if (data.length < 22) fail('truncated Office ZIP');
  let end = -1;
  const lower = Math.max(0, data.length - 22 - 65_535);
  for (let index = data.length - 22; index >= lower; index--) {
    if (data.readUInt32LE(index) !== 0x06054b50) continue;
    if (index + 22 + data.readUInt16LE(index + 20) === data.length) { end = index; break; }
  }
  if (end < 0) fail('Office ZIP end record is missing or has trailing data');
  if (data.readUInt16LE(end + 4) !== 0 || data.readUInt16LE(end + 6) !== 0) fail('multi-disk Office ZIP is unsupported');
  const count = data.readUInt16LE(end + 10);
  const centralSize = data.readUInt32LE(end + 12);
  const centralOffset = data.readUInt32LE(end + 16);
  if (data.readUInt16LE(end + 8) !== count || count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    fail('ZIP64 Office archives are unsupported');
  }
  if (count > MAX_ENTRIES || centralOffset + centralSize !== end) fail('Office ZIP central directory is invalid or too large');
  const entries = new Map<string, ZipEntry>();
  let cursor = centralOffset;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || data.readUInt32LE(cursor) !== 0x02014b50) fail('invalid Office ZIP central entry');
    const flags = data.readUInt16LE(cursor + 8);
    const method = data.readUInt16LE(cursor + 10);
    const checksum = data.readUInt32LE(cursor + 16);
    const compressedSize = data.readUInt32LE(cursor + 20);
    const size = data.readUInt32LE(cursor + 24);
    const nameLength = data.readUInt16LE(cursor + 28);
    const extraLength = data.readUInt16LE(cursor + 30);
    const commentLength = data.readUInt16LE(cursor + 32);
    const offset = data.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > end || offset === 0xffffffff || compressedSize === 0xffffffff || size === 0xffffffff) fail('invalid or ZIP64 Office ZIP entry');
    if ((flags & 1) !== 0) fail('encrypted Office ZIP entries are unsupported');
    if (method !== 0 && method !== 8) fail('unsupported Office ZIP compression method');
    if (size > MAX_ENTRY_BYTES) fail('Office ZIP entry exceeds 8 MiB limit');
    const rawName = data.subarray(cursor + 46, cursor + 46 + nameLength);
    let name: string;
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(rawName);
    } catch {
      fail('Office ZIP entry name is not valid UTF-8');
    }
    canonicalPart(name);
    const key = name.toLowerCase();
    if (entries.has(key)) fail('Office ZIP contains case-insensitive duplicate entries');
    if (/(^|\/)vbaProject\.bin$/i.test(name)) fail('macro-enabled Office packages are unsupported');
    entries.set(key, { name, flags, method, checksum, compressedSize, size, offset });
    cursor = next;
  }
  if (cursor !== end) fail('Office ZIP central directory size mismatch');
  return { data, entries };
}

export function readEntry(archive: OfficeArchive, name: string): Buffer | undefined {
  const entry = archive.entries.get(name.toLowerCase());
  if (!entry) return undefined;
  const data = archive.data;
  const offset = entry.offset;
  if (offset + 30 > data.length || data.readUInt32LE(offset) !== 0x04034b50) fail('invalid Office ZIP local header');
  const flags = data.readUInt16LE(offset + 6);
  const method = data.readUInt16LE(offset + 8);
  const nameLength = data.readUInt16LE(offset + 26);
  const extraLength = data.readUInt16LE(offset + 28);
  if (flags !== entry.flags || method !== entry.method) fail('Office ZIP local and central headers disagree');
  const start = offset + 30 + nameLength + extraLength;
  const finish = start + entry.compressedSize;
  if (finish > data.length) fail('truncated Office ZIP entry');
  const localName = data.subarray(offset + 30, offset + 30 + nameLength);
  if (!localName.equals(Buffer.from(entry.name, 'utf8'))) fail('Office ZIP local entry name mismatch');
  if ((flags & 8) === 0 && (data.readUInt32LE(offset + 14) !== entry.checksum ||
      data.readUInt32LE(offset + 18) !== entry.compressedSize || data.readUInt32LE(offset + 22) !== entry.size)) {
    fail('Office ZIP local entry checksum or sizes disagree');
  }
  const compressed = data.subarray(start, finish);
  let plain: Buffer;
  if (method === 0) plain = compressed;
  else {
    try {
      plain = inflateRawSync(compressed, { maxOutputLength: Math.min(MAX_ENTRY_BYTES, entry.size) + 1 });
    } catch {
      fail('Office ZIP entry cannot be inflated within bounds');
    }
  }
  if (plain.length !== entry.size || plain.length > MAX_ENTRY_BYTES || crc32(plain) !== entry.checksum) fail('Office ZIP entry size or CRC mismatch');
  return plain;
}

export interface OfficePackageEntry {
  name: string;
  data: Buffer;
}

export interface OfficePackageReader {
  has(name: string): boolean;
  names(): string[];
  read(name: string): Buffer | undefined;
  entries(): OfficePackageEntry[];
}

export function openOfficePackage(data: Buffer): OfficePackageReader {
  const archive = parseArchive(data);
  return {
    has: name => archive.entries.has(name.toLowerCase()),
    names: () => [...archive.entries.keys()],
    read: name => readEntry(archive, name),
    entries: () => {
      let selectedBytes = 0;
      return [...archive.entries.values()].map(entry => {
        const plain = readEntry(archive, entry.name)!;
        selectedBytes += plain.length;
        if (selectedBytes > MAX_SELECTED_BYTES) fail('Office package exceeds 32 MiB uncompressed limit');
        return { name: entry.name, data: plain };
      });
    },
  };
}
