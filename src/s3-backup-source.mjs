import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { assertPrivateBackupRoot, withPrivateBackupDirectory } from './s3-backup-local-state.mjs';
import { s3BackupPathComponents, S3_MANIFEST_FILE_LIMIT, S3_STAGED_FILE_LIMIT } from './s3-backup-manifest.mjs';

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
// Linux O_PATH (not exposed by Node on every supported architecture API).
// A metadata-only descriptor must be proven regular before opening for IO.
const linuxOPath = constants.O_PATH ?? 0o10000000;
const big = { bigint: true };
const at = (directory, component) => join('/proc/self/fd', String(directory.fd), component);
const fingerprint = (path, stat) => createHash('sha256').update(JSON.stringify([
  path, ...[stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String),
])).digest('hex');
const changed = () => new Error('The backup source changed. Review the source again.');

export const S3_SPOOL_CAPACITY = 'S3_SPOOL_CAPACITY';
const SPOOL_HEADROOM = 8n * 1024n * 1024n;
const spoolUnavailable = () => Object.assign(new Error('Backup staging space is insufficient or could not be checked.'), {
  code: S3_SPOOL_CAPACITY,
});
async function checkSpoolCapacity(dir, size, inspectSpace) {
  let info;
  try { info = await inspectSpace(dir, { bigint: true }); }
  catch { throw spoolUnavailable(); }
  if (typeof info?.bavail !== 'bigint' || typeof info?.bsize !== 'bigint' ||
      info.bavail < 0n || info.bsize <= 0n || info.bavail * info.bsize < BigInt(size) + SPOOL_HEADROOM) {
    throw spoolUnavailable();
  }
}

function assertSource(stat, rootDevice, limit) {
  if (!stat.isFile() || stat.dev !== rootDevice || stat.nlink !== 1n) {
    throw new Error('Choose a regular, unlinked source file on the configured filesystem.');
  }
  if (stat.size < 0n || stat.size > BigInt(limit)) {
    throw new Error('Selected source exceeds the native file job limit of '+(limit / 1048576)+' MiB.');
  }
}

// The operator must choose an approved local data root and control its mount
// configuration. A submitted path never chooses the root or crosses a symlink.
// The fingerprint is a freshness check, not a substitute for authorization.
export function createS3BackupSource(root, { spoolRoot, largeFiles = false, inspectSpace = statfs } = {}) {
  assertPrivateBackupRoot(root);
  const limit = spoolRoot && largeFiles === true ? S3_STAGED_FILE_LIMIT : S3_MANIFEST_FILE_LIMIT;
  async function selected(path, task) {
    const components = s3BackupPathComponents(path);
    const handles = [];
    try {
      let parent = await open(root, directoryFlags);
      handles.push(parent);
      const rootDevice = (await parent.stat(big)).dev;
      for (const component of components.slice(0, -1)) {
        parent = await open(at(parent, component), directoryFlags);
        handles.push(parent);
        if ((await parent.stat(big)).dev !== rootDevice) throw new Error('A backup source cannot cross filesystems.');
      }
      const entry = at(parent, components.at(-1));
      const pinned = await open(entry, linuxOPath | constants.O_NOFOLLOW);
      handles.push(pinned);
      const before = await pinned.stat(big);
      assertSource(before, rootDevice, limit);
      const handle = await open('/proc/self/fd/' + pinned.fd, constants.O_RDONLY | constants.O_NONBLOCK);
      handles.push(handle);
      const stat = await handle.stat(big);
      assertSource(stat, rootDevice, limit);
      const revision = fingerprint(path, stat);
      if (revision !== fingerprint(path, before)) throw changed();
      return await task({ handle, entry, size: Number(stat.size), revision, rootDevice });
    } finally {
      await Promise.allSettled(handles.reverse().map(handle => handle.close()));
    }
  }

  async function transferReviewed(path, expectedRevision, sink, beforeRead) {
    if (typeof expectedRevision !== 'string' || !/^[0-9a-f]{64}$/.test(expectedRevision)) {
      throw new TypeError('A reviewed backup source revision is required.');
    }
    return selected(path, async ({ handle, entry, size, revision, rootDevice }) => {
      if (revision !== expectedRevision) throw changed();
      if (beforeRead) await beforeRead(size);
      const buffer = Buffer.alloc(Math.min(size, 256 * 1024));
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
        if (!bytesRead) throw changed();
        await sink(buffer.subarray(0, bytesRead), offset, size);
        offset += bytesRead;
      }
      if ((await handle.read(Buffer.alloc(1), 0, 1, size)).bytesRead) throw changed();
      const after = await handle.stat(big);
      const named = await lstat(entry, big).catch(() => { throw changed(); });
      assertSource(after, rootDevice, limit);
      if (!named.isFile() || fingerprint(path, after) !== revision || fingerprint(path, named) !== revision) throw changed();
      return size;
    });
  }

  async function readReviewed(path, revision) {
    let bytes;
    await transferReviewed(path, revision, (chunk, offset, size) => {
      if (size > S3_MANIFEST_FILE_LIMIT) throw new Error('A large source requires private staging.');
      bytes ||= Buffer.alloc(size);
      bytes.set(chunk, offset);
    });
    return bytes ?? Buffer.alloc(0);
  }

  return Object.freeze({
    preview: path => selected(path, async ({ size, revision }) => ({ path, size, revision })),
    readReviewed,
    async backupReviewed(job, { path, revision }) {
      if (spoolRoot) {
        return withPrivateBackupDirectory(spoolRoot, async dir => {
          const name = join(dir, '.' + randomUUID() + '.upload');
          const handle = await open(name, 'wx+', 0o600);
          try {
            await unlink(name);
            // Finish and recheck the reviewed read before sending any data.
            const size = await transferReviewed(path, revision, chunk => handle.writeFile(chunk),
              reviewedSize => checkSpoolCapacity(dir, reviewedSize, inspectSpace));
            return await job.backupStaged({ path, size, handle });
          } catch (error) {
            if (['ENOSPC', 'EDQUOT'].includes(error?.code)) throw spoolUnavailable();
            throw error;
          } finally { await handle.close(); }
        });
      }
      const bytes = await readReviewed(path, revision);
      return job.backup({ path, bytes });
    },
  });
}
