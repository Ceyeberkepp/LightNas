import { createExternalBackupRecoveryCheck, listIndexedExternalBackups } from './external-backup-intake.mjs';
import { readExternalBackupOperatorConfig } from './external-backup-operator-config.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// Read-only, explicitly configured directory. Browser input cannot choose a
// root, signing key, producer, output path or backup action.
export function createExternalBackupView(path = process.env.LIGHTNAS_EXTERNAL_BACKUP_RECOVERY_CONFIG) {
  if (process.platform !== 'linux' || typeof path !== 'string' || !path) return null;
  let checking = false;
  let availableAgainAt = 0;
  let listing = false;
  return {
    async list() {
      if (listing) return {status:429,body:{error:'The backup list is being loaded. Try again.'}};
      listing = true;
      try {
        return {status:200,body:await listIndexedExternalBackups(await readExternalBackupOperatorConfig(path))};
      } catch {
        return {status:409,body:{error:'The external backup list is unavailable on this appliance.'}};
      } finally { listing = false; }
    },
    async verify(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.keys(input).length !== 1 || typeof input.bundleId !== 'string' || !uuid.test(input.bundleId)) {
        return { status:400, body:{error:'Enter a sealed external backup bundle ID.'} };
      }
      if (checking || Date.now() < availableAgainAt) {
        return { status:429, body:{error:'Another backup check is running or has just finished. Wait a few seconds.'} };
      }
      checking = true;
      try {
        let check;
        try {
          check = createExternalBackupRecoveryCheck(await readExternalBackupOperatorConfig(path));
        } catch {
          return { status:409, body:{error:'This appliance does not have a usable external backup configuration.'} };
        }
        const result = await check(input.bundleId);
        return {status:200,body:{bundleId:result.bundleId, artifactCount:result.artifactCount,
          totalBytes:result.totalBytes,state:'sealed-copy-reverified',restoreTested:false}};
      } catch {
        return { status:409, body:{error:'This sealed backup could not be verified. No restore was run.'} };
      } finally {
        checking = false;
        availableAgainAt = Date.now() + 5000;
      }
    },
  };
}
