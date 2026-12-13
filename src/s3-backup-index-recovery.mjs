import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { openExportedS3RecoveryIndex } from './s3-backup-catalog.mjs';
import { createS3FileBackupJob } from './s3-backup-file-job.mjs';
import {
  assertBackupOutputName, assertPrivateBackupRoot, publishNewBackupFile, withPrivateBackupDirectory,
} from './s3-backup-local-state.mjs';

// Only the local operator scripts use environment settings. An export never
// provides a destination, credentials, or a URL to contact.
export function s3IndexRecoverySettings(env = process.env) {
  return {
    configuredEndpoint: env.LIGHTNAS_S3_BACKUP_ENDPOINT,
    destination: { bucket: env.LIGHTNAS_S3_BACKUP_BUCKET, region: env.LIGHTNAS_S3_BACKUP_REGION,
      prefix: env.LIGHTNAS_S3_BACKUP_PREFIX, ownerAccountId: env.LIGHTNAS_S3_BACKUP_OWNER },
    credentials: { accessKeyId: env.LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID, secretAccessKey: env.LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY,
      sessionToken: env.LIGHTNAS_S3_BACKUP_SESSION_TOKEN },
  };
}

export async function describeS3PointFromExport({ exportRoot, indexName, expectedSha256, id }, settings) {
  const catalog = await openExportedS3RecoveryIndex({ exportRoot, name: indexName, expectedSha256 });
  const job = createS3FileBackupJob({ ...settings, catalog });
  return job.describeRecoveryPoint(id);
}

// Only the content selected by a trusted index may be read. The separate
// operator-owned staging directory is never a catalog or restore-in-place path.
export async function stageS3FileFromExport({ exportRoot, indexName, expectedSha256, stagingRoot, id, path, name },
  { destination, credentials, configuredEndpoint, fetchImpl } = {}) {
  assertPrivateBackupRoot(exportRoot);
  assertPrivateBackupRoot(stagingRoot);
  assertBackupOutputName(name);
  const [source, target] = await Promise.all([realpath(exportRoot), realpath(stagingRoot)]);
  if (source === target || source.startsWith(target + '/') || target.startsWith(source + '/')) {
    throw new Error('Recovery staging must be separate from the exported index.');
  }
  return withPrivateBackupDirectory(stagingRoot, async (dir, fd) => {
    const [sourceInfo, targetInfo] = await Promise.all([lstat(source, { bigint: true }), fd.stat({ bigint: true })]);
    if (sourceInfo.dev === targetInfo.dev && sourceInfo.ino === targetInfo.ino) {
      throw new Error('Recovery staging must be separate from the exported index.');
    }
    try {
      await lstat(join(dir, name));
      throw new Error('The staged recovery filename already exists.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const catalog = await openExportedS3RecoveryIndex({ exportRoot, name: indexName, expectedSha256 });
    const job = createS3FileBackupJob({ catalog, destination, credentials, configuredEndpoint, fetchImpl });
    const bytes = await job.restore({ id, path });
    await publishNewBackupFile(dir, fd, name, bytes);
    return { state: 'file-staged-and-verified', id, name, size: bytes.length };
  });
}
