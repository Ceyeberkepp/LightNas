import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import {
  getVerifiedS3BackupObject, normalizeS3BackupDestination, NATIVE_S3_OBJECT_LIMIT, putS3BackupObject,
} from './s3-backup-destination.mjs';
import {
  encodeS3BackupManifest, readS3BackupManifest, reconstructS3BackupFile, S3_MANIFEST_FILE_LIMIT, verifyS3BackupFile, writeS3BackupFileToTemporaryHandle,
} from './s3-backup-manifest.mjs';

import {
  assertBackupOutputName, publishNewBackupStream, withPrivateBackupDirectory,
} from './s3-backup-local-state.mjs';

const sha256 = hashInput => createHash('sha256').update(hashInput).digest('hex');
const receiptFor = bytes => ({ sha256: sha256(bytes), size: bytes.byteLength });

// Internal job foundation. The caller supplies bytes from an approved source
// and trusted host configuration; optional staging writes only to a new name.
export function createS3FileBackupJob({ catalog, destination, credentials, configuredEndpoint, fetchImpl, stagingRoot, stagingExcludedRoot }) {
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

  return Object.freeze({
    async backup({ path, bytes }) {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > S3_MANIFEST_FILE_LIMIT) {
        throw new TypeError('The native S3 file job accepts at most 32 MiB of file bytes.');
      }
      const snapshot = Buffer.from(bytes);
      const chunks = [];
      for (let offset = 0; offset < snapshot.length; offset += NATIVE_S3_OBJECT_LIMIT) {
        chunks.push(snapshot.subarray(offset, offset + NATIVE_S3_OBJECT_LIMIT));
      }
      const objects = chunks.map(receiptFor);
      // Validate the logical path and construct the canonical manifest before
      // issuing any network requests.
      const manifest = encodeS3BackupManifest([{ path, ...receiptFor(snapshot), objects }]);
      const verified = new Set();
      for (let index = 0; index < chunks.length; index++) {
        const receipt = objects[index];
        if (verified.has(receipt.sha256)) continue;
        await uploadAndVerify(chunks[index], receipt);
        verified.add(receipt.sha256);
      }
      await uploadAndVerify(manifest.bytes, manifest.receipt);
      // A failed or interrupted job may leave unreferenced objects. Never
      // delete them here; another recovery point might reference those hashes.
      return catalog.publish({ destinationId, manifest: manifest.receipt });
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
