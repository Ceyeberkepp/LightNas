const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export const nativeS3BackupVisible = appliance => appliance?.role === 'administrator' && appliance.nativeS3FileJobs === true;

export function createNativeS3BackupFlow({ request, selectSource, reviewBackup, showComplete, active }) {
  let running = false;
  return async function openNativeS3Backup() {
    if (running || !active()) return;
    running = true;
    try {
      const path = await selectSource();
      if (!path || !active()) return;
      const preview = await request('/api/backups/s3/preview', { path });
      if (!active()) return;
      const { approvalId, destination, size, expiresAt } = preview;
      if (preview.operation !== 'native-s3.backup-file' || preview.path !== path || !ID.test(approvalId) ||
          !Number.isSafeInteger(size) || size < 0 || !Number.isFinite(Date.parse(expiresAt)) ||
          !['endpoint', 'bucket', 'prefix', 'region'].every(key => typeof destination?.[key] === 'string' && destination[key])) {
        throw Error('The native S3 backup preview could not be verified.');
      }
      const accepted = await reviewBackup({ path, size, expiresAt, destination: {
        endpoint: destination.endpoint, bucket: destination.bucket, prefix: destination.prefix, region: destination.region,
      } });
      if (accepted !== true || !active()) return;
      const result = await request('/api/backups/s3/run', { approvalId, confirmed: true });
      if (!ID.test(result?.recoveryPointId)) throw Error('The backup returned no verified recovery point.');
      if (active()) await showComplete({ recoveryPointId: result.recoveryPointId });
    } finally {
      running = false;
    }
  };
}
