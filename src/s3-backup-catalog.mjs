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
  records.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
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
          version: 1, format: 'lightnas-native-s3-recovery-index', exportedAt: new Date().toISOString(), records,
        }) + '\n');
        await publishNewBackupFile(out, outputFd, name, bytes);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        return { state: 'index-exported', count: records.length, size: bytes.length, sha256 };
      }));
    },
  });
}
