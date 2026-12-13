import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import {
  getVerifiedS3BackupObject, normalizeS3BackupDestination, NATIVE_S3_OBJECT_LIMIT, putS3BackupObject,
} from './s3-backup-destination.mjs';
import {
  encodeS3BackupManifest, readS3BackupManifest, reconstructS3BackupFile, s3BackupPathComponents, S3_MANIFEST_FILE_LIMIT, S3_STAGED_FILE_LIMIT, verifyS3BackupFile, writeS3BackupFileToTemporaryHandle,
} from './s3-backup-manifest.mjs';

import {
  assertBackupOutputName, publishNewBackupStream, withPrivateBackupDirectory,
} from './s3-backup-local-state.mjs';

const sha256 = hashInput => createHash('sha256').update(hashInput).digest('hex');
const receiptFor = bytes => ({ sha256: sha256(bytes), size: bytes.byteLength });

// Internal job foundation. The caller supplies bytes from an approved source
// and trusted host configuration; optional staging writes only to a new name.
export function createS3FileBackupJob({ catalog, destination, credentials, configuredEndpoint, fetchImpl, stagingRoot, stagingExcludedRoot, largeFiles = false }) {
  const checked = normalizeS3BackupDestination(destination, { configuredEndpoint });
  const endpointIdentity = configuredEndpoint === undefined ? 'aws-commercial' : new URL(configuredEndpoint).origin;
  const destinationId = sha256(JSON.stringify({ endpointIdentity, ...checked }));
  const auth = Object.freeze({
    accessKeyId: credentials?.accessKeyId, secretAccessKey: credentials?.secretAccessKey, sessionToken: credentials?.sessionToken,
  });
  const options = { configuredEndpoint, fetchImpl };
  const readObject = receipt => getVerifiedS3BackupObject(checked, auth, receipt, options);
  async function uploadAndVerify(bytes, expected) {
    const result = await putS3BackupObject(checked, auth, bytes, options);
    if (result.receipt.sha256 !== expected.sha256 || result.receipt.size !== expected.size) {
      throw new Error('The S3 upload receipt did not match the source bytes.');
    }
    // Also verify pre-existing objects. A duplicate response alone cannot
    // establish that a known key actually contains intact bytes.
    await readObject(expected);
  }

  async function readPoint(id) {
    const point = await catalog.read(id);
    if (point.destinationId !== destinationId) {
      throw new Error('The recovery point belongs to a different S3 destination.');
    }
    const bytes = await readObject(point.manifest);
    return { point, bytes };
  }

  async function restore({ id, path }) {
    const { point, bytes } = await readPoint(id);
    return reconstructS3BackupFile(bytes, point.manifest, path, readObject);
  }

  async function backupChunks(path, size, chunks, complete = async () => {}, limit = S3_MANIFEST_FILE_LIMIT) {
    s3BackupPathComponents(path);
    if (!Number.isSafeInteger(size) || size < 0 || size > limit) {
      throw new TypeError('The native S3 file job exceeds its configured file limit.');
    }
    const whole = createHash('sha256');
    const objects = [];
    const verified = new Set();
    let total = 0;
    for await (const bytes of chunks) {
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > NATIVE_S3_OBJECT_LIMIT ||
          bytes.length > size - total || objects.length >= 128) throw new Error('Invalid backup file chunk.');
      const snapshot = Buffer.from(bytes);
      whole.update(snapshot);
      total += snapshot.length;
      const receipt = receiptFor(snapshot);
      objects.push(receipt);
      if (!verified.has(receipt.sha256)) {
        await uploadAndVerify(snapshot, receipt);
        verified.add(receipt.sha256);
      }
    }
    if (total !== size) throw new Error('The complete backup source was not read.');
    await complete();
    const manifest = encodeS3BackupManifest([{ path, size, sha256: whole.digest('hex'), objects }]);
    await uploadAndVerify(manifest.bytes, manifest.receipt);
    return catalog.publish({ destinationId, manifest: manifest.receipt });
  }

  return Object.freeze({
    async backup({ path, bytes }) {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > S3_MANIFEST_FILE_LIMIT) {
        throw new TypeError('The native S3 file job accepts at most 32 MiB of file bytes.');
      }
      const snapshot = Buffer.from(bytes);
      return backupChunks(path, snapshot.length, (function* () {
        for (let offset = 0; offset < snapshot.length; offset += NATIVE_S3_OBJECT_LIMIT) {
          yield snapshot.subarray(offset, offset + NATIVE_S3_OBJECT_LIMIT);
        }
      })());
    },
    // Only call this with the private, anonymous source spool.
    async backupStaged({ path, size, handle }) {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.nlink !== 0n || before.uid !== BigInt(process.getuid()) || (before.mode & 0o077n) !== 0n ||
          !Number.isSafeInteger(size) || BigInt(size) !== before.size) throw new Error('Invalid private backup spool.');
      const chunks = (async function* () {
        for (let offset = 0; offset < size;) {
          const chunk = Buffer.alloc(Math.min(NATIVE_S3_OBJECT_LIMIT, size - offset));
          for (let filled = 0; filled < chunk.length;) {
            const { bytesRead } = await handle.read(chunk, filled, chunk.length - filled, offset + filled);
            if (!bytesRead) throw new Error('The complete backup source was not read.');
            filled += bytesRead;
          }
          offset += chunk.length;
          yield chunk;
        }
      })();
      return backupChunks(path, size, chunks, async () => {
        const after = await handle.stat({ bigint: true });
        if (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'nlink'].some(key => before[key] !== after[key])) {
          throw new Error('The private backup spool changed.');
        }
      }, largeFiles === true ? S3_STAGED_FILE_LIMIT : S3_MANIFEST_FILE_LIMIT);
    },
    async listRecoveryPoints() {
      const points = await catalog.list({ destinationId });
      return points.map(({ id, createdAt }) => ({ id, createdAt }));
    },
    async describeRecoveryPoint(id) {
      const { point, bytes } = await readPoint(id);
      const { files } = readS3BackupManifest(bytes, point.manifest);
      return { id: point.id, createdAt: point.createdAt, files: files.map(({ path, size }) => ({ path, size })) };
    },
    async verifyFile({ id, path }) {
      const { point, bytes } = await readPoint(id);
      const { size } = await verifyS3BackupFile(bytes, point.manifest, path, readObject);
      return { state: 'file-verified', id: point.id, path, size };
    },
    restore,
    async restoreToStaging({ id, path, name }) {
      assertBackupOutputName(name);
      return withPrivateBackupDirectory(stagingRoot, async (dir, directory) => {
        if (stagingExcludedRoot) {
          const [source, target] = await Promise.all([
            realpath(stagingExcludedRoot), realpath('/proc/self/fd/' + directory.fd),
          ]);
          const [sourceInfo, targetInfo] = await Promise.all([lstat(source, { bigint: true }), directory.stat({ bigint: true })]);
          if (source === target || source.startsWith(target + '/') || target.startsWith(source + '/') ||
              (sourceInfo.dev === targetInfo.dev && sourceInfo.ino === targetInfo.ino)) {
            throw new Error('Recovery staging must be separate from the exported index.');
          }
          try {
            await lstat(join(dir, name));
            throw new Error('The staged recovery filename already exists.');
          } catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        const { point, bytes } = await readPoint(id);
        const { size } = await publishNewBackupStream(dir, directory, name,
          handle => writeS3BackupFileToTemporaryHandle(bytes, point.manifest, path, readObject, handle));
        return { name, size };
      });
    },
  });
}
