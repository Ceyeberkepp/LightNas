const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export const nativeS3RecoveryVisible = appliance => appliance?.role === 'administrator' && appliance.nativeS3Recovery === true;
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

export function createNativeS3RecoveryFlow({ request, choosePoint, chooseFile, saveFile, showVerified, showEmpty, active }) {
  let busy = false;
  return async function openNativeS3Recovery() {
    if (busy || !active()) return;
    busy = true;
    try {
      const { recoveryPoints } = await request('/api/backups/s3/recovery/list', {});
      if (!active()) return;
      if (!Array.isArray(recoveryPoints)) throw Error('Native S3 recovery points could not be read.');
      if (!recoveryPoints.length) return await showEmpty();
      const id = await choosePoint(recoveryPoints);
      if (!id || !active()) return;
      if (!ID.test(id) || !recoveryPoints.some(point => point.id === id)) throw Error('Choose one of the listed recovery points.');
      const details = await request('/api/backups/s3/recovery/details', { id });
      if (!active()) return;
      if (details.id !== id || !Array.isArray(details.files)) throw Error('The recovery point could not be verified.');
      const selection = await chooseFile(details.files);
      const path = typeof selection === 'string' ? selection : selection?.path;
      const mode = typeof selection === 'string' ? 'download' : selection?.mode;
      if (!path || !active()) return;
      const file = details.files.find(entry => entry.path === path);
      if (!file || !Number.isSafeInteger(file.size) || file.size < 0) throw Error('Choose a verified file from this recovery point.');
      if (mode === 'verify') {
        const result = await request('/api/backups/s3/recovery/verify', { id, path });
        if (result?.state !== 'file-verified' || result.id !== id || result.path !== path || result.size !== file.size) {
          throw Error('The S3 file verification result did not match the recovery point.');
        }
        if (active()) await showVerified(file);
        return;
      }
      if (mode !== 'download') throw Error('Choose file verification or download.');
      if (file.size > 32 * 1024 * 1024) throw Error('Files over 32 MiB require operator recovery to private staging. Choose Verify only to check this file.');
      const blob = await request('/api/backups/s3/recovery/download', { id, path }, 'blob');
      if (blob.size !== file.size) throw Error('The verified file length did not match the recovery point.');
      if (active()) await saveFile(blob, path.split('/').at(-1));
    } finally {
      busy = false;
    }
  };
}
