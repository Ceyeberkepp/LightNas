import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, opendir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { assertBackupOutputName, assertPrivateBackupRoot, publishNewBackupFile, withPrivateBackupDirectory } from './s3-backup-local-state.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
const MAX_RECORD = 4096;
const MAX_SCAN = 4096;
const MAX_MANIFEST = 4 * 1024 * 1024;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const INDEX_FORMAT = 'lightnas-native-s3-recovery-index';
const compareRecords = (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
const hashBytes = bytes => createHash('sha256').update(bytes).digest('hex');
const isMatch = (pattern, value) => typeof value === 'string' && pattern.test(value);
const invalid = () => new TypeError('Invalid native backup recovery point.');
const exact = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const recordName = id => {
  if (!isMatch(UUID, id)) throw invalid();
  return id + '.json';
};

function recordFor(id, destinationId, manifest, createdAt) {
  const instant = typeof createdAt === 'string' && Date.parse(createdAt);
  if (!isMatch(UUID, id) || !isMatch(SHA, destinationId) ||
      !Number.isFinite(instant) || new Date(instant).toISOString() !== createdAt ||
      !exact(manifest, ['sha256', 'size']) || !isMatch(SHA, manifest.sha256) ||
      !Number.isSafeInteger(manifest.size) || manifest.size < 1 || manifest.size > MAX_MANIFEST) throw invalid();
  return Object.freeze({
    version: 1, id, destinationId, createdAt,
    manifest: Object.freeze({ sha256: manifest.sha256, size: manifest.size }),
  });
}

function parseRecord(bytes, id) {
  let value;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw invalid(); }
  if (!exact(value, ['version', 'id', 'destinationId', 'createdAt', 'manifest']) || value.version !== 1 || value.id !== id) throw invalid();
  const record = recordFor(id, value.destinationId, value.manifest, value.createdAt);
  if (!Buffer.from(JSON.stringify(record)).equals(bytes)) throw invalid();
  return record;
}

async function readRecord(dir, id, uid) {
  const handle = await open(join(dir, recordName(id)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o077) !== 0 || stat.size < 1 || stat.size > MAX_RECORD) throw invalid();
    const bytes = Buffer.alloc(MAX_RECORD + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size || offset > MAX_RECORD) throw invalid();
    return parseRecord(bytes.subarray(0, offset), id);
  } finally { await handle.close(); }
}

async function scanRecords(dir, uid, destinationId) {
  const records = [];
  let scanned = 0;
  for await (const entry of await opendir(dir)) {
    if (++scanned > MAX_SCAN) throw new Error('Backup catalog exceeds its scan limit.');
    if (!entry.name.endsWith('.json')) continue;
    const id = entry.name.slice(0, -5);
    if (!isMatch(UUID, id)) continue;
    const record = await readRecord(dir, id, uid);
    if (destinationId === undefined || record.destinationId === destinationId) records.push(record);
  }
  records.sort(compareRecords);
  return records;
}

// root must be an operator-owned private directory on a local Linux filesystem.
// It is never derived from a backup, path submitted by a browser, or the object
// store. Open the directory without symlink following and hold its descriptor
// across each operation so later pathname replacement cannot redirect the IO.
export function createS3BackupCatalog(root) {
  assertPrivateBackupRoot(root);
  const uid = process.getuid();
  const within = task => withPrivateBackupDirectory(root, task);

  return Object.freeze({
    async publish({ id = randomUUID(), destinationId, manifest, createdAt = new Date().toISOString() }) {
      const record = recordFor(id, destinationId, manifest, createdAt);
      return within(async (dir, directory) => {
        await publishNewBackupFile(dir, directory, recordName(id), JSON.stringify(record));
        return record;
      });
    },
    async read(id) {
      return within(dir => readRecord(dir, id, uid));
    },
    async list({ limit = 100, destinationId } = {}) {
      if (destinationId !== undefined && !isMatch(SHA, destinationId)) throw invalid();
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new TypeError('Backup catalog limit must be 1–100.');
      return within(async dir => (await scanRecords(dir, uid, destinationId)).slice(0, limit));
    },
    // Operator-only export of the trusted index. Do not use the public
    // recovery list here: its pagination would silently truncate the copy.
    async exportTo({ outputRoot, name }) {
      assertPrivateBackupRoot(outputRoot);
      assertBackupOutputName(name);
      const [source, target] = await Promise.all([realpath(root), realpath(outputRoot)]);
      if (source === target || source.startsWith(target + '/') || target.startsWith(source + '/')) {
        throw new Error('Choose a separate private recovery-index export directory.');
      }
      return within(async (dir, sourceFd) => withPrivateBackupDirectory(outputRoot, async (out, outputFd) => {
        const [one, two] = await Promise.all([sourceFd.stat({ bigint: true }), outputFd.stat({ bigint: true })]);
        if (one.dev === two.dev && one.ino === two.ino) throw new Error('Choose a separate private recovery-index export directory.');
        const records = await scanRecords(dir, uid);
        const after = await sourceFd.stat({ bigint: true });
        if (after.mtimeNs !== one.mtimeNs || after.ctimeNs !== one.ctimeNs) {
          throw new Error('The recovery index changed during export. Wait for active backups to finish and retry.');
        }
        const bytes = Buffer.from(JSON.stringify({
          version: 1, format: INDEX_FORMAT, exportedAt: new Date().toISOString(), records,
        }) + '\n');
        if (bytes.length > MAX_INDEX_BYTES) throw invalid();
        await publishNewBackupFile(out, outputFd, name, bytes);
        const sha256 = hashBytes(bytes);
        return { state: 'index-exported', count: records.length, size: bytes.length, sha256 };
      }));
    },
  });
}

// Open a separately protected export without installing it as a live catalog.
// The expected digest must come from trusted storage, not from the object store.
export async function openExportedS3RecoveryIndex({ exportRoot, name, expectedSha256 }) {
  assertBackupOutputName(name);
  if (!isMatch(SHA, expectedSha256)) throw invalid();
  const bytes = await withPrivateBackupDirectory(exportRoot, async dir => {
    const pinned = await open(join(dir, name), (constants.O_PATH ?? 0o10000000) | constants.O_NOFOLLOW);
    let file;
    const same = (a, b) => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'nlink'].every(key => a[key] === b[key]);
    try {
      const info = await pinned.stat({ bigint: true });
      if (!info.isFile() || info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n) !== 0n ||
          info.nlink !== 1n || info.size < 1n || info.size > BigInt(MAX_INDEX_BYTES)) throw invalid();
      file = await open('/proc/self/fd/' + pinned.fd, constants.O_RDONLY | constants.O_NONBLOCK);
      if (!same(info, await file.stat({ bigint: true }))) throw invalid();
      const buffer = Buffer.alloc(Number(info.size) + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (BigInt(length) !== info.size || !same(info, await file.stat({ bigint: true }))) throw invalid();
      return buffer.subarray(0, length);
    } finally {
      try { if (file) await file.close(); } finally { await pinned.close(); }
    }
  });
  if (hashBytes(bytes) !== expectedSha256) throw new Error('S3 recovery index does not match the trusted digest.');
  let index;
  try { index = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw invalid(); }
  if (!exact(index, ['version', 'format', 'exportedAt', 'records']) || index.version !== 1 || index.format !== INDEX_FORMAT ||
      typeof index.exportedAt !== 'string' || !Number.isFinite(Date.parse(index.exportedAt)) ||
      new Date(index.exportedAt).toISOString() !== index.exportedAt ||
      !Array.isArray(index.records) || index.records.length > MAX_SCAN) throw invalid();
  const records = [];
  const seen = new Map();
  for (const row of index.records) {
    const record = parseRecord(Buffer.from(JSON.stringify(row)), row?.id);
    if (seen.has(record.id)) throw invalid();
    records.push(record);
    seen.set(record.id, record);
  }
  records.sort(compareRecords);
  if (!Buffer.from(JSON.stringify({ version: 1, format: INDEX_FORMAT, exportedAt: index.exportedAt, records }) + '\n').equals(bytes)) {
    throw invalid();
  }
  return Object.freeze({
    count: records.length,
    exportedAt: index.exportedAt,
    listSummaries() {
      return records.map(({ id, createdAt, destinationId }) => ({ id, createdAt, destinationId }));
    },
    async read(id) {
      recordName(id);
      if (!seen.has(id)) throw invalid();
      return seen.get(id);
    },
    async list({ limit = 100, destinationId } = {}) {
      if (destinationId !== undefined && !isMatch(SHA, destinationId)) throw invalid();
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw invalid();
      return records.filter(row => destinationId === undefined || row.destinationId === destinationId).slice(0, limit);
    },
  });
}
