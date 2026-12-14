import { probeS3BackupDestination } from './s3-backup-destination.mjs';

// This milestone checks one operator-configured target. No browser-supplied
// hosts, credentials, bucket names, or prefixes cross the probe boundary.
export function createHostS3BackupProbe({ env = process.env, fetchImpl } = {}) {
  let pending = false;
  return async function checkConfiguredDestination() {
    const {
      LIGHTNAS_S3_BACKUP_ENDPOINT: configuredEndpoint,
      LIGHTNAS_S3_BACKUP_REGION: region,
      LIGHTNAS_S3_BACKUP_BUCKET: bucket,
      LIGHTNAS_S3_BACKUP_PREFIX: prefix,
      LIGHTNAS_S3_BACKUP_OWNER: ownerAccountId,
      LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID: accessKeyId,
      LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY: secretAccessKey,
      LIGHTNAS_S3_BACKUP_SESSION_TOKEN: sessionToken,
    } = env;
    if (![region, bucket, prefix, accessKeyId, secretAccessKey].every(Boolean)) return { state: 'not-configured' };
    if (pending) return { state: 'busy' };
    pending = true;
    try {
      return await probeS3BackupDestination({ region, bucket, prefix, ownerAccountId },
        { accessKeyId, secretAccessKey, sessionToken }, { configuredEndpoint, fetchImpl });
    } catch {
      // A malformed host configuration is an operator problem; do not expose
      // its values or stack trace to the browser or request log.
      return { state: 'invalid-configuration' };
    } finally {
      pending = false;
    }
  };
}
